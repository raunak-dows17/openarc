import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Database } from "../src/adapters/persistence/sqlite/Database";
import { SqliteInstructionStore } from "../src/adapters/persistence/sqlite/SqliteInstructionStore";
import { SqliteKnowledgeLedger } from "../src/adapters/persistence/sqlite/SqliteKnowledgeLedger";
import { SqliteLearningStore } from "../src/adapters/persistence/sqlite/SqliteLearningStore";
import { SqliteJobStore } from "../src/adapters/persistence/sqlite/SqliteJobStore";
import { SqliteMemoryStore } from "../src/adapters/persistence/sqlite/SqliteMemoryStore";
import { SqliteProfileStore } from "../src/adapters/persistence/sqlite/SqliteProfileStore";
import { SqliteSessionStore, SqliteTraceStore } from "../src/adapters/persistence/sqlite/SqliteSessionStore";
import { cosine, ftsQuery, recencyScore } from "../src/adapters/persistence/sqlite/vector";
import type { InstructionSet, Job, KnowledgeEntry, Memory, Persona } from "../src/domain/entities";
import { TTL_SECONDS } from "../src/domain/value-objects/Freshness";

const NOW = new Date();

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

  it("maps external channels to sessions and rotates them", async () => {
    const sessions = new SqliteSessionStore(db);

    expect(await sessions.sessionForChannel("telegram", "42")).toBeUndefined();

    const first = sessions.newSessionId();
    await sessions.setSessionForChannel("telegram", "42", first, NOW);
    expect(await sessions.sessionForChannel("telegram", "42")).toBe(first);

    const second = sessions.newSessionId();
    await sessions.setSessionForChannel("telegram", "42", second, NOW);
    expect(await sessions.sessionForChannel("telegram", "42")).toBe(second);

    expect(await sessions.sessionForChannel("telegram", "99")).toBeUndefined();
    expect(await sessions.sessionForChannel("discord", "42")).toBeUndefined();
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

  it("lists sessions with counts and an auto-title from the first user message", async () => {
    const sessions = new SqliteSessionStore(db);
    const first = sessions.newSessionId();
    await sessions.appendMessage(first, {
      id: "a1",
      role: "user",
      content: "How do I index a SQLite table?",
      createdAt: NOW,
    });
    await sessions.appendMessage(first, {
      id: "a2",
      role: "assistant",
      content: "Use CREATE INDEX.",
      createdAt: new Date(NOW.getTime() + 1000),
    });

    const second = sessions.newSessionId();
    await sessions.appendMessage(second, {
      id: "b1",
      role: "user",
      content: "Summarize the release notes",
      createdAt: new Date(NOW.getTime() + 2000),
    });

    const stamp = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
    db.raw.prepare("UPDATE sessions SET updated_at = ? WHERE id = ?").run(stamp(1000), first);
    db.raw.prepare("UPDATE sessions SET updated_at = ? WHERE id = ?").run(stamp(2000), second);

    const listed = await sessions.listSessions(10);
    expect(listed.map((session) => session.id)).toEqual([second, first]);
    expect(listed[0]?.title).toBe("Summarize the release notes");
    expect(listed[0]?.messageCount).toBe(1);
    expect(listed[1]?.messageCount).toBe(2);
    expect(listed[0]?.updatedAt.getTime()).toBeGreaterThan(listed[1]?.updatedAt.getTime() ?? 0);
  });

  it("renames a session without letting auto-title overwrite it", async () => {
    const sessions = new SqliteSessionStore(db);
    const id = sessions.newSessionId();
    await sessions.appendMessage(id, {
      id: "c1",
      role: "user",
      content: "first message becomes the title",
      createdAt: NOW,
    });

    await sessions.renameSession(id, "  Renamed   session  ");
    let [summary] = await sessions.listSessions(1);
    expect(summary?.title).toBe("Renamed session");

    await sessions.appendMessage(id, {
      id: "c2",
      role: "user",
      content: "a later message must not replace the rename",
      createdAt: new Date(NOW.getTime() + 1000),
    });
    [summary] = await sessions.listSessions(1);
    expect(summary?.title).toBe("Renamed session");
  });

  it("deletes a session with its messages, events, and channel bindings", async () => {
    const sessions = new SqliteSessionStore(db);
    const id = sessions.newSessionId();
    await sessions.appendMessage(id, {
      id: "d1",
      role: "user",
      content: "hello",
      createdAt: NOW,
    });
    await sessions.setSessionForChannel("telegram", "7", id, NOW);
    await sessions.deleteSession(id);

    expect(await sessions.listMessages(id)).toEqual([]);
    expect(await sessions.sessionForChannel("telegram", "7")).toBeUndefined();
    expect(await sessions.listSessions(10)).toEqual([]);
    const events = db.raw
      .prepare("SELECT COUNT(*) AS count FROM events WHERE session_id = ?")
      .get(id) as { count: number };
    expect(events.count).toBe(0);
  });

  it("lists full message history in order", async () => {
    const sessions = new SqliteSessionStore(db);
    const id = sessions.newSessionId();
    for (let index = 0; index < 5; index += 1) {
      await sessions.appendMessage(id, {
        id: `m${index}`,
        role: index % 2 === 0 ? "user" : "assistant",
        content: `message ${index}`,
        createdAt: new Date(NOW.getTime() + index * 1000),
      });
    }

    const messages = await sessions.listMessages(id);
    expect(messages.map((message) => message.content)).toEqual([
      "message 0",
      "message 1",
      "message 2",
      "message 3",
      "message 4",
    ]);
    expect(await sessions.listMessages(id, 2)).toHaveLength(2);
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

  it("lists recent non-superseded knowledge for the memory explorer", async () => {
    const ledger = new SqliteKnowledgeLedger(db);
    const first = knowledge({ claim: "First claim.", verifiedAt: new Date(NOW.getTime() - 1000) });
    const second = knowledge({ claim: "Second claim.", verifiedAt: NOW });
    await ledger.upsert(first);
    await ledger.upsert(second);
    await ledger.supersede(first.id, second.id);

    const listed = await ledger.list(10);
    expect(listed.map((entry) => entry.id)).toEqual([second.id]);
    expect((await ledger.list(10))[0]?.claim).toBe("Second claim.");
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

  it("seeds the profile once, then reads persisted identity", async () => {
    const store = new SqliteProfileStore(db);
    const seed = { agentName: "Arc", userName: "", persona: "calm and precise" };

    const first = await store.ensure(seed, NOW);
    expect(first.profile).toEqual(seed);
    expect(first.activePersonaId).toBeTruthy();

    // A changed config is a seed, not an override of live edits.
    const second = await store.ensure({ ...seed, persona: "different" }, NOW);
    expect(second.profile.persona).toBe("calm and precise");
    expect(second.activePersonaId).toBe(first.activePersonaId);

    await store.save({ agentName: "Nova", userName: "Raunak", persona: "ignored" }, NOW);
    const stored = await store.get();
    expect(stored?.profile.agentName).toBe("Nova");
    expect(stored?.profile.userName).toBe("Raunak");
  });

  it("creates, activates, edits, and deletes personas", async () => {
    const store = new SqliteProfileStore(db);
    await store.ensure({ agentName: "Arc", userName: "", persona: "calm" }, NOW);

    const brief: Persona = {
      id: randomUUID(),
      name: "Brief",
      prompt: "answer in one sentence",
      createdAt: NOW,
      updatedAt: NOW,
    };
    await store.savePersona(brief);

    expect((await store.persona("brief"))?.id).toBe(brief.id);
    expect(await store.listPersonas()).toHaveLength(2);
    await expect(
      store.savePersona({ ...brief, id: randomUUID(), name: "BRIEF" }),
    ).rejects.toThrow(/already exists/);

    await store.setActivePersona(brief.id, NOW);
    expect((await store.get())?.profile.persona).toBe("answer in one sentence");

    await store.savePersona({ ...brief, prompt: "one word only", updatedAt: NOW });
    expect((await store.get())?.profile.persona).toBe("one word only");

    await store.deletePersona(brief.id);
    expect(await store.persona("Brief")).toBeUndefined();
  });

  it("stores instructions by scope and filters them per session", async () => {
    const store = new SqliteInstructionStore(db);
    const base = {
      priority: 0,
      enabled: true,
      createdAt: NOW,
      updatedAt: NOW,
    };
    const global: InstructionSet = {
      ...base,
      id: "i-global",
      scope: "global",
      name: "Style",
      content: "Use metric units.",
    };
    const agent: InstructionSet = {
      ...base,
      id: "i-agent",
      scope: "agent",
      name: "Tone",
      content: "Be terse.",
      priority: 5,
    };
    const sessionA: InstructionSet = {
      ...base,
      id: "i-a",
      scope: "session",
      name: "Task A",
      content: "We are debugging SQLite.",
      sessionId: "s1",
    };
    const sessionB: InstructionSet = {
      ...base,
      id: "i-b",
      scope: "session",
      name: "Task B",
      content: "We are writing docs.",
      sessionId: "s2",
    };
    for (const instruction of [global, agent, sessionA, sessionB]) {
      await store.save(instruction);
    }

    const forS1 = await store.listForSession("s1");
    expect(forS1.map((entry) => entry.name)).toEqual(["Tone", "Style", "Task A"]);
    expect(forS1.find((entry) => entry.name === "Task A")?.sessionId).toBe("s1");

    const onlySessionA = await store.list({ scope: "session", sessionId: "s1" });
    expect(onlySessionA.map((entry) => entry.id)).toEqual(["i-a"]);

    await store.setEnabled("i-global", false, NOW);
    const disabled = await store.list({ scope: "global" });
    expect(disabled[0]?.enabled).toBe(false);

    await store.delete("i-a");
    expect((await store.listForSession("s1")).map((entry) => entry.id)).toEqual([
      "i-agent",
      "i-global",
    ]);
  });

  it("migrates a legacy instructions table to include session_id", async () => {
    const legacyPath = join(dir, "legacy.db");
    const legacy = new DatabaseSync(legacyPath);
    legacy.exec(
      `CREATE TABLE instructions (
         id TEXT PRIMARY KEY, scope TEXT NOT NULL, name TEXT NOT NULL,
         content TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0,
         enabled INTEGER NOT NULL DEFAULT 1,
         created_at TEXT NOT NULL, updated_at TEXT NOT NULL
       )`,
    );
    legacy.close();

    const migrated = new Database(legacyPath);
    const columns = migrated.raw.prepare("PRAGMA table_info(instructions)").all() as unknown as Array<{
      name: string;
    }>;
    expect(columns.map((column) => column.name)).toContain("session_id");
    migrated.close();
  });

  it("stores jobs, finds them by name, and orders them by due time", async () => {
    const store = new SqliteJobStore(db);
    const base: Job = {
      id: randomUUID(),
      name: "Morning brief",
      cron: "0 9 * * *",
      prompt: "Summarize the news.",
      enabled: true,
      createdAt: NOW,
      updatedAt: NOW,
      nextRunAt: NOW,
      runCount: 0,
    };
    const later: Job = {
      ...base,
      id: randomUUID(),
      name: "Weekly review",
      nextRunAt: new Date(NOW.getTime() + 7_200_000),
      runCount: 2,
      lastStatus: "ok",
      lastRunAt: NOW,
    };
    await store.save(base);
    await store.save(later);

    expect((await store.byIdOrName("morning BRIEF"))?.id).toBe(base.id);
    expect((await store.list()).map((job) => job.name)).toEqual(["Morning brief", "Weekly review"]);

    expect((await store.dueAt(NOW)).map((job) => job.name)).toEqual(["Morning brief"]);
    const dueLater = await store.dueAt(new Date(NOW.getTime() + 7_200_000));
    expect(dueLater.map((job) => job.name)).toEqual(["Morning brief", "Weekly review"]);
    expect((await store.byIdOrName("Weekly review"))?.runCount).toBe(2);

    await expect(
      store.save({ ...base, id: randomUUID(), name: "WEEKLY REVIEW" }),
    ).rejects.toThrow(/already exists/);
  });

  it("records job runs, marks results, and recovers interrupted runs", async () => {
    const store = new SqliteJobStore(db);
    const job: Job = {
      id: "job-1",
      name: "Nightly",
      cron: "0 2 * * *",
      prompt: "Check the logs.",
      enabled: true,
      createdAt: NOW,
      updatedAt: NOW,
      nextRunAt: NOW,
      runCount: 1,
    };
    await store.save(job);
    await store.recordRun({
      id: "run-1",
      jobId: job.id,
      sessionId: "s1",
      startedAt: NOW,
      status: "running",
    });

    expect(await store.recoverRunning(new Date(NOW.getTime() + 1000))).toBe(1);
    const [recovered] = await store.runs(job.id, 5);
    expect(recovered?.status).toBe("error");
    expect(recovered?.error).toContain("interrupted");
    expect(recovered?.finishedAt).toBeDefined();
    expect((await store.byIdOrName(job.id))?.lastStatus).toBe("error");

    await store.recordRun({
      id: "run-2",
      jobId: job.id,
      sessionId: "s2",
      startedAt: new Date(NOW.getTime() + 2000),
      status: "running",
    });
    await store.finishRun("run-2", "ok", "all good", undefined, new Date(NOW.getTime() + 3000));
    await store.markResult(job.id, "ok", undefined, new Date(NOW.getTime() + 3000));
    await store.markRun(job.id, NOW, new Date(NOW.getTime() + 3000));

    const runs = await store.runs(job.id, 5);
    expect(runs.map((run) => run.id)).toEqual(["run-2", "run-1"]);
    expect(runs[0]).toMatchObject({ status: "ok", output: "all good", sessionId: "s2" });
    const updated = await store.byIdOrName("Nightly");
    expect(updated?.lastStatus).toBe("ok");
    expect(updated?.lastError).toBeUndefined();
    expect(updated?.runCount).toBe(2);
    expect(updated?.lastRunAt?.getTime()).toBe(NOW.getTime());

    await store.delete(job.id);
    expect(await store.list()).toHaveLength(0);
    expect(await store.runs(job.id, 5)).toHaveLength(0);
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
