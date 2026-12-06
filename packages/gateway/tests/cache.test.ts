import { describe, expect, it } from "vitest";
import { SemanticCache } from "../src/application/cache";
import { SqliteCacheStore } from "../src/adapters/storage/cacheStore";
import { GatewayDatabase } from "../src/adapters/storage/database";
import { sha256 } from "../src/composition";
import { promptKey } from "../src/domain/prompt";
import { FakeEmbedder, FixedClock, chatRequest } from "./helpers/fakes";

function setup(
  options: Partial<{ enabled: boolean; ttlSeconds: number; threshold: number }> = {},
  onSkip?: (reason: string) => void,
) {
  const db = new GatewayDatabase(":memory:");
  const store = new SqliteCacheStore(db);
  const clock = new FixedClock(new Date("2026-02-01T10:00:00.000Z"));
  const embedder = new FakeEmbedder({
    [promptKey(chatRequest({ messages: [{ role: "user", content: "how do I reverse a list?" }] }))]: [1, 0, 0],
    [promptKey(chatRequest({ messages: [{ role: "user", content: "how do I reverse a linked list?" }] }))]: [0.98, 0.2, 0],
    [promptKey(chatRequest({ messages: [{ role: "user", content: "how do I bake bread?" }] }))]: [0, 1, 0],
  });

  const cache = new SemanticCache({
    store,
    embedder,
    clock,
    options: {
      enabled: options.enabled ?? true,
      ttlSeconds: options.ttlSeconds ?? 3600,
      threshold: options.threshold ?? 0.93,
      hash: sha256,
      ...(onSkip ? { onSkip } : {}),
    },
  });

  return { db, store, clock, embedder, cache };
}

const usage = { promptTokens: 12, completionTokens: 40, totalTokens: 52 };

describe("semantic cache", () => {
  it("misses on a cold store and explains why", async () => {
    const { db, cache } = setup();
    const decision = await cache.lookup(chatRequest());
    expect(decision.match).toBeUndefined();
    expect(decision.reason).toBe("no similar entry");
    db.close();
  });

  it("serves an exact repeat without consulting the embedder", async () => {
    const { db, cache, embedder } = setup();
    const request = chatRequest({ messages: [{ role: "user", content: "how do I reverse a list?" }] });
    await cache.store(request, "use a two-pointer walk", usage);

    const before = embedder.availableCalls;
    const decision = await cache.lookup(request);
    expect(decision.match?.kind).toBe("exact");
    expect(decision.match?.entry.response).toBe("use a two-pointer walk");
    expect(embedder.availableCalls).toBe(before);
    db.close();
  });

  it("serves a reworded question above the similarity threshold", async () => {
    const { db, cache } = setup();
    await cache.store(
      chatRequest({ messages: [{ role: "user", content: "how do I reverse a list?" }] }),
      "use a two-pointer walk",
      usage,
    );

    const decision = await cache.lookup(
      chatRequest({ messages: [{ role: "user", content: "how do I reverse a linked list?" }] }),
    );
    expect(decision.match?.kind).toBe("semantic");
    expect(decision.match?.similarity).toBeGreaterThan(0.93);
    db.close();
  });

  it("refuses an unrelated question", async () => {
    const { db, cache } = setup();
    await cache.store(
      chatRequest({ messages: [{ role: "user", content: "how do I reverse a list?" }] }),
      "use a two-pointer walk",
      usage,
    );

    const decision = await cache.lookup(
      chatRequest({ messages: [{ role: "user", content: "how do I bake bread?" }] }),
    );
    expect(decision.match).toBeUndefined();
    db.close();
  });

  it("never caches a volatile prompt", async () => {
    const { db, cache } = setup();
    const request = chatRequest({ messages: [{ role: "user", content: "what is the latest node release?" }] });

    expect(await cache.store(request, "v22", usage)).toBe(false);
    const decision = await cache.lookup(request);
    expect(decision.reason).toBe("volatile prompt");
    db.close();
  });

  it("never caches tool-calling requests", async () => {
    const { db, cache } = setup();
    const request = chatRequest({ tools: [{ type: "function", function: { name: "search" } }] });
    expect(await cache.store(request, "done", usage)).toBe(false);
    expect((await cache.lookup(request)).reason).toBe("tools present");
    db.close();
  });

  it("expires entries after the TTL", async () => {
    const { db, cache, clock } = setup({ ttlSeconds: 60 });
    const request = chatRequest({ messages: [{ role: "user", content: "how do I reverse a list?" }] });
    await cache.store(request, "use a two-pointer walk", usage);

    clock.advance(30_000);
    expect((await cache.lookup(request)).match).toBeDefined();

    clock.advance(31_000);
    expect((await cache.lookup(request)).match).toBeUndefined();
    db.close();
  });

  it("keeps models apart", async () => {
    const { db, cache } = setup();
    const request = chatRequest({ messages: [{ role: "user", content: "how do I reverse a list?" }] });
    await cache.store(request, "answer", usage);

    const other = await cache.lookup({ ...request, model: "llama3.1:8b" });
    expect(other.match).toBeUndefined();
    db.close();
  });

  it("falls back to exact matching when no embedding model exists", async () => {
    const db = new GatewayDatabase(":memory:");
    const clock = new FixedClock(new Date("2026-02-01T10:00:00.000Z"));
    const cache = new SemanticCache({
      store: new SqliteCacheStore(db),
      embedder: new FakeEmbedder({}, false),
      clock,
      options: { enabled: true, ttlSeconds: 3600, threshold: 0.93, hash: sha256 },
    });

    const request = chatRequest({ messages: [{ role: "user", content: "hello" }] });
    await cache.store(request, "hi there", usage);

    expect((await cache.lookup(request)).match?.kind).toBe("exact");
    const reworded = await cache.lookup(
      chatRequest({ messages: [{ role: "user", content: "hello there" }] }),
    );
    expect(reworded.match).toBeUndefined();
    expect(reworded.reason).toBe("no embedding model");
    db.close();
  });

  it("does nothing when disabled", async () => {
    const { db, cache } = setup({ enabled: false });
    const request = chatRequest();
    expect(await cache.store(request, "answer", usage)).toBe(false);
    expect((await cache.lookup(request)).reason).toBe("cache disabled");
    db.close();
  });

  it("counts hits and prunes expired rows", async () => {
    const { db, cache, store, clock } = setup({ ttlSeconds: 60 });
    const request = chatRequest({ messages: [{ role: "user", content: "hello" }] });
    await cache.store(request, "hi", usage);
    await cache.touch((await cache.lookup(request)).match!.entry.id);

    expect((await store.stats(clock.now())).hits).toBe(1);

    clock.advance(61_000);
    expect(await store.prune(clock.now())).toBe(1);
    expect((await store.stats(clock.now())).entries).toBe(0);
    db.close();
  });

  it("explains a refusal once instead of failing silently", async () => {
    const reasons: string[] = [];
    const { db, cache } = setup({}, (reason) => reasons.push(reason));
    const request = chatRequest({ messages: [{ role: "user", content: "hello" }] });

    // A reasoning model that spends its whole budget thinking returns no
    // content. Replaying that would be worse than a miss, so it is refused.
    expect(await cache.store(request, "   ", usage)).toBe(false);
    expect(await cache.store(request, "", usage)).toBe(false);
    expect(reasons).toEqual(["empty answer"]);

    // The reason is reported once, not on every request.
    expect(await cache.store(request, "answer", usage)).toBe(true);
    expect(reasons).toEqual(["empty answer"]);
    db.close();
  });
});
