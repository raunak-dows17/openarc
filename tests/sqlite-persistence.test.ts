import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Database } from "../src/adapters/persistence/sqlite/Database";
import { SqliteKnowledgeLedger } from "../src/adapters/persistence/sqlite/SqliteKnowledgeLedger";
import { SqliteLearningStore } from "../src/adapters/persistence/sqlite/SqliteLearningStore";
import { SqliteMemoryStore } from "../src/adapters/persistence/sqlite/SqliteMemoryStore";
import { SqliteSessionStore, SqliteTraceStore } from "../src/adapters/persistence/sqlite/SqliteSessionStore";
import { cosine, ftsQuery, recencyScore } from "../src/adapters/persistence/sqlite/vector";
import type { KnowledgeEntry, Memory } from "../src/domain/entities";
import { TTL_SECONDS } from "../src/domain/value-objects/Freshness";

const NOW = new Date("2026-11-01T12:00:00Z");

function memory(overrides: Partial<Memory> = {}): Memory {
  return {
    id: randomUUID(),
    kind: "fact",
    content: "The user prefers pnpm over npm for JavaScript projects.",
    importance: 0.7,
    confidence: 0.9,
    createdAt: NOW,
    useCount: 0,
    ...overrides,
  };
}

function knowledge(overrides: Partial<KnowledgeEntry> = {}): KnowledgeEntry {
  return {
    id: randomUUID(),
    claim: "Node 26 is the current LTS release.",
    kind: "web_fact",
    sourceUrl: "https://nodejs.org/en/about/previous-releases",
    sourceTitle: "Node.js releases",
    fetchedAt: NOW,
    verifiedAt: NOW,
    ttlSeconds: TTL_SECONDS.web_fact,
    confidence: 0.8,
    useCount: 0,
    ...overrides,
  };
}

describe("sqlite persistence", () => {
  let dir: string;
  let db: Database;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "openarc-test-"));
    db = new Database(join(dir, "test.db"));
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips a session and its messages in order", async () => {
    const sessions = new SqliteSessionStore(db);
    const sessionId = sessions.newSessionId();

    await sessions.appendMessage(sessionId, {
      id: "m1",
      role: "user",
      content: "hello",
      createdAt: NOW,
    });
    await sessions.appendMessage(sessionId, {
      id: "m2",
      role: "assistant",
      content: "hi there",
      createdAt: new Date(NOW.getTime() + 1000),
    });

    const messages = await sessions.recentMessages(sessionId, 10);
    expect(messages.map((message) => message.content)).toEqual(["hello", "hi there"]);
    expect(messages[0]?.role).toBe("user");
    expect(messages[1]?.createdAt.getTime()).toBeGreaterThan(messages[0]?.createdAt.getTime() ?? 0);
  });

  it("persists tool calls and tool names on messages", async () => {
    const sessions = new SqliteSessionStore(db);
    await sessions.appendMessage("s1", {
      id: "m1",
      role: "assistant",
      content: "",
      toolCalls: [{ id: "c1", name: "fs_read", args: { path: "a.md" } }],
      createdAt: NOW,
    });
    await sessions.appendMessage("s1", {
      id: "m2",
      role: "tool",
      content: "[tool] ok",
      toolName: "fs_read",
      createdAt: NOW,
    });

    const messages = await sessions.recentMessages("s1", 10);
    expect(messages[0]?.toolCalls?.[0]?.name).toBe("fs_read");
    expect(messages[1]?.toolName).toBe("fs_read");
  });

  it("saves memories and finds them with full-text search", async () => {
    const store = new SqliteMemoryStore(db);
    const target = memory();
    await store.save(target);
    await store.save(memory({ content: "Unrelated note about gardening tomatoes." }));

    const hits = await store.searchByText("pnpm javascript", 5);
    expect(hits.map((hit) => hit.id)).toContain(target.id);

    const stats = await store.stats();
    expect(stats.count).toBe(2);
    expect(stats.byKind.fact).toBe(2);
  });

  it("ranks vector matches by cosine similarity", async () => {
    const store = new SqliteMemoryStore(db);
    const close = memory({ content: "close match", embedding: Float32Array.from([1, 0, 0]) });
    const far = memory({ content: "far match", embedding: Float32Array.from([0, 1, 0]) });
    await store.save(close);
    await store.save(far);

    const results = await store.searchByVector(Float32Array.from([1, 0.05, 0]), 5);
    expect(results[0]?.id).toBe(close.id);
  });

  it("marks memories as used", async () => {
    const store = new SqliteMemoryStore(db);
    const entry = memory();
    await store.save(entry);

    await store.markUsed([entry.id], NOW);
    const [updated] = await store.list(1);
    expect(updated?.useCount).toBe(1);
    expect(updated?.lastUsedAt?.toISOString()).toBe(NOW.toISOString());
  });

  it("deletes memories and keeps FTS in sync", async () => {
    const store = new SqliteMemoryStore(db);
    const entry = memory();
    await store.save(entry);
    await store.delete(entry.id);

    expect(await store.searchByText("pnpm", 5)).toEqual([]);
    expect((await store.stats()).count).toBe(0);
  });

  it("stores knowledge and reports freshness by TTL", async () => {
    const ledger = new SqliteKnowledgeLedger(db);
    await ledger.upsert(knowledge());
    await ledger.upsert(
      knowledge({
        claim: "An older claim about Node 24.",
        verifiedAt: new Date(NOW.getTime() - 48 * 3600_000),
      }),
    );

    const stats = await ledger.stats();
    expect(stats.count).toBe(2);
    expect(stats.fresh).toBe(1);
    expect(stats.stale).toBe(1);
  });

  it("finds knowledge by full-text search and marks superseded entries dead", async () => {
    const ledger = new SqliteKnowledgeLedger(db);
    const first = knowledge();
    await ledger.upsert(first);

    const hits = await ledger.search("Node LTS release", null, 5);
    expect(hits.map((hit) => hit.entry.id)).toContain(first.id);
    expect(hits[0]?.fresh).toBe(true);

    const second = knowledge({ claim: "Node 26.1 is the newest LTS point release." });
    await ledger.upsert(second);
    await ledger.supersede(first.id, second.id);

    const after = await ledger.search("Node LTS release", null, 5);
    expect(after.map((hit) => hit.entry.id)).not.toContain(first.id);
    expect(await ledger.byUrl(first.sourceUrl ?? "")).toBeDefined();
  });

  it("appends traces to the database", async () => {
    const traces = new SqliteTraceStore(db, join(dir, "traces"));
    await traces.append("s1", { type: "turn.started" });
    const row = db.raw.prepare("SELECT type FROM events WHERE session_id = ?").get("s1") as
      | { type: string }
      | undefined;
    expect(row?.type).toBe("turn.started");
  });

  it("nudges memory salience after feedback and clamps at the floor", async () => {
    const store = new SqliteMemoryStore(db);
    const entry = memory({ importance: 0.5, confidence: 0.5 });
    await store.save(entry);

    await store.adjust([entry.id], { importance: 0.06, confidence: 0.04 });
    let [updated] = await store.list(1);
    expect(updated?.importance).toBeCloseTo(0.56);
    expect(updated?.confidence).toBeCloseTo(0.54);

    await store.adjust([entry.id], { importance: -5, confidence: -5 });
    [updated] = await store.list(1);
    expect(updated?.importance).toBe(0.02);
    expect(updated?.confidence).toBe(0.02);
  });

  it("lowers knowledge confidence when an answer is disputed", async () => {
    const ledger = new SqliteKnowledgeLedger(db);
    const entry = knowledge({ confidence: 0.75 });
    await ledger.upsert(entry);

    await ledger.adjustConfidence([entry.id], -0.22);

    const found = await ledger.byUrl(entry.sourceUrl ?? "");
    expect(found?.confidence).toBeCloseTo(0.53);
  });

  it("records turns, rates them once, and tracks model wins", async () => {
    const learning = new SqliteLearningStore(db);
    await learning.recordTurn({
      id: "t1",
      sessionId: "s1",
      model: "qwen3:8b",
      userText: "what is the latest node lts?",
      assistantText: "Node 26 [1].",
      memoryIds: ["m1", "m2"],
      knowledgeIds: ["k1"],
      createdAt: NOW,
    });

    const last = await learning.lastTurn("s1");
    expect(last?.id).toBe("t1");
    expect(last?.memoryIds).toEqual(["m1", "m2"]);
    expect((await learning.byId("t1"))?.model).toBe("qwen3:8b");

    expect(await learning.rateTurn("t1", "good", "nice", NOW)).toBe(true);
    expect(await learning.rateTurn("t1", "bad", undefined, NOW)).toBe(false);

    const rated = await learning.byId("t1");
    expect(rated?.rating).toBe("good");
    expect(rated?.note).toBe("nice");
    expect(rated?.ratedAt?.toISOString()).toBe(NOW.toISOString());

    await learning.recordModelOutcome("qwen3:8b", { win: true }, NOW);
    await learning.recordModelOutcome("qwen3:8b", { win: false }, NOW);
    const [stat] = await learning.modelStats();
    expect(stat).toMatchObject({ model: "qwen3:8b", tasks: 2, wins: 1 });

    expect(await learning.feedbackStats()).toEqual({ good: 1, bad: 0, unrated: 0 });
  });
});

describe("vector helpers", () => {
  it("computes cosine similarity", () => {
    expect(cosine(Float32Array.from([1, 0]), Float32Array.from([1, 0]))).toBeCloseTo(1);
    expect(cosine(Float32Array.from([1, 0]), Float32Array.from([0, 1]))).toBeCloseTo(0);
    expect(cosine(Float32Array.from([0, 0]), Float32Array.from([1, 0]))).toBe(0);
  });

  it("builds a safe OR query and drops stop words", () => {
    expect(ftsQuery("what is the node version?")).toBe('"node" OR "version"');
    expect(ftsQuery("   ")).toBeUndefined();
    expect(ftsQuery('"unbalanced "quote"')).toBe('"unbalanced" OR "quote"');
  });

  it("decays older memories", () => {
    expect(recencyScore(NOW, NOW)).toBeCloseTo(1);
    expect(recencyScore(new Date(NOW.getTime() - 30 * 86_400_000), NOW)).toBeCloseTo(0.5);
  });
});
