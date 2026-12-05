import { describe, expect, it } from "vitest";
import { BudgetGuard } from "../src/application/budget";
import { SemanticCache } from "../src/application/cache";
import { Gateway } from "../src/application/pipeline";
import { SqliteCacheStore } from "../src/adapters/storage/cacheStore";
import { GatewayDatabase } from "../src/adapters/storage/database";
import { SqliteLedger } from "../src/adapters/storage/ledger";
import { sha256 } from "../src/composition";
import { promptKey } from "../src/domain/prompt";
import { Redactor } from "../src/domain/redaction";
import {
  FakeEmbedder,
  FakeUpstream,
  FixedClock,
  chatRequest,
  chunk,
  completion,
  type ReplySource,
} from "./helpers/fakes";

interface HarnessOptions {
  replies: ReplySource;
  cacheEnabled?: boolean;
  redact?: boolean;
  dailyTokenCap?: number;
  threshold?: number;
  embedder?: FakeEmbedder;
}

function harness(options: HarnessOptions) {
  const db = new GatewayDatabase(":memory:");
  const clock = new FixedClock(new Date("2026-02-01T10:00:00.000Z"));
  const ledger = new SqliteLedger(db);
  const store = new SqliteCacheStore(db);
  const upstream = new FakeUpstream(options.replies);
  const embedder = options.embedder ?? new FakeEmbedder({}, false);

  const cache = new SemanticCache({
    store,
    embedder,
    clock,
    options: {
      enabled: options.cacheEnabled ?? true,
      ttlSeconds: 3600,
      threshold: options.threshold ?? 0.93,
      hash: sha256,
    },
  });
  const budget = new BudgetGuard({
    ledger,
    clock,
    options: { dailyTokenCap: options.dailyTokenCap ?? 0 },
  });
  const gateway = new Gateway({
    upstream,
    ledger,
    cache,
    budget,
    redactor: new Redactor(),
    clock,
    options: { redact: options.redact ?? true, cacheEnabled: options.cacheEnabled ?? true },
  });

  return { db, ledger, store, upstream, gateway, clock, cache };
}

const USAGE = { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 };

describe("gateway pipeline", () => {
  it("forwards a request and records it in the ledger", async () => {
    const { db, gateway, ledger, upstream } = harness({
      replies: { json: completion("hello there", USAGE) },
    });

    const response = await gateway.handle({
      request: chatRequest(),
      project: "docs",
      headers: {},
    });

    expect(response.status).toBe(200);
    expect(upstream.requests).toHaveLength(1);
    expect((response.json as { choices: Array<{ message: { content: string } }> }).choices[0]?.message.content).toBe(
      "hello there",
    );
    expect(response.headers["x-openarc-cache"]).toBe("miss");

    const summary = await ledger.summary();
    expect(summary.requests).toBe(1);
    expect(summary.totalTokens).toBe(28);
    expect(summary.byProject[0]?.project).toBe("docs");
    db.close();
  });

  it("redacts before the prompt leaves and restores the answer", async () => {
    const { db, gateway, upstream } = harness({
      replies: {
        json: completion("I will email [[EMAIL_1]] and call [[PHONE_1]].", USAGE),
      },
    });

    const response = await gateway.handle({
      request: chatRequest({
        messages: [
          { role: "user", content: "email raunak@example.com or call +91 98765 43210" },
        ],
      }),
      project: "default",
      headers: {},
    });

    const sent = upstream.sentBodies()[0];
    const sentText = sent?.messages[0]?.content as string;
    expect(sentText).not.toContain("raunak@example.com");
    expect(sentText).toContain("[[EMAIL_1]]");

    const content = (response.json as { choices: Array<{ message: { content: string } }> })
      .choices[0]?.message.content;
    expect(content).toBe("I will email raunak@example.com and call +91 98765 43210.");
    expect(response.meta.redacted).toBe(2);
    db.close();
  });

  it("restores placeholders in a reasoning trace as well as the answer", async () => {
    const { db, gateway } = harness({
      replies: {
        json: {
          ...(completion("Done.", USAGE) as Record<string, unknown>),
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: "Done.",
                reasoning: "The user asked me to mail [[EMAIL_1]].",
              },
              finish_reason: "stop",
            },
          ],
        },
      },
    });

    const response = await gateway.handle({
      request: chatRequest({ messages: [{ role: "user", content: "mail raunak@example.com" }] }),
      project: "default",
      headers: {},
    });

    const message = (response.json as { choices: Array<{ message: { reasoning: string } }> })
      .choices[0]?.message;
    expect(message?.reasoning).toBe("The user asked me to mail raunak@example.com.");
    db.close();
  });

  it("leaves prompts untouched when redaction is off", async () => {
    const { db, gateway, upstream } = harness({
      replies: { json: completion("ok", USAGE) },
      redact: false,
    });

    await gateway.handle({
      request: chatRequest({ messages: [{ role: "user", content: "mail raunak@example.com" }] }),
      project: "default",
      headers: {},
    });

    expect(upstream.sentBodies()[0]?.messages[0]?.content).toBe("mail raunak@example.com");
    db.close();
  });

  it("restores a placeholder split across stream chunks", async () => {
    const { db, gateway, ledger, upstream } = harness({
      replies: {
        frames: [
          chunk("Sending to [[EMAIL"),
          chunk("_1]] now."),
          chunk("", "stop"),
          JSON.stringify({ usage: USAGE }),
          "[DONE]",
        ],
      },
    });

    const response = await gateway.handle({
      request: chatRequest({
        messages: [{ role: "user", content: "email raunak@example.com" }],
        stream: true,
      }),
      project: "default",
      headers: {},
    });

    expect(response.stream).toBeDefined();
    const text = await new Response(response.stream).text();
    expect(text).toContain("raunak@example.com");
    expect(text).not.toContain("[[EMAIL_1]]");
    expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
    expect(upstream.sentBodies()[0]?.messages[0]?.content).toContain("[[EMAIL_1]]");

    const summary = await ledger.summary();
    expect(summary.requests).toBe(1);
    expect(summary.totalTokens).toBe(28);
    db.close();
  });

  it("serves an exact repeat from cache without calling the model", async () => {
    const { db, gateway, ledger, upstream } = harness({
      replies: { json: completion("a monad is a burrito", USAGE) },
    });
    const request = chatRequest({ messages: [{ role: "user", content: "what is a monad?" }] });

    await gateway.handle({ request, project: "default", headers: {} });
    const second = await gateway.handle({ request, project: "default", headers: {} });

    expect(upstream.requests).toHaveLength(1);
    expect(second.meta.cacheKind).toBe("exact");
    expect(second.headers["x-openarc-cache"]).toBe("hit");
    const content = (second.json as { choices: Array<{ message: { content: string } }> })
      .choices[0]?.message.content;
    expect(content).toBe("a monad is a burrito");

    const summary = await ledger.summary();
    expect(summary.cacheHits).toBe(1);
    expect(summary.tokensAvoided).toBe(28);
    db.close();
  });

  it("replays a cached answer as a stream", async () => {
    const { db, gateway, upstream } = harness({
      replies: {
        frames: [chunk("cached answer"), chunk("", "stop"), JSON.stringify({ usage: USAGE }), "[DONE]"],
      },
    });
    const request = chatRequest({
      messages: [{ role: "user", content: "tell me a fact" }],
      stream: true,
    });

    const first = await gateway.handle({ request, project: "default", headers: {} });
    // The cache is written when the stream finishes, so the first reply must be drained.
    await new Response(first.stream).text();
    const second = await gateway.handle({ request, project: "default", headers: {} });

    expect(upstream.requests).toHaveLength(1);
    const text = await new Response(second.stream).text();
    expect(text).toContain("cached answer");
    expect(text).toContain("[DONE]");
    db.close();
  });

  it("serves a reworded question from the semantic cache", async () => {
    const first = chatRequest({ messages: [{ role: "user", content: "what is a monad?" }] });
    const second = chatRequest({ messages: [{ role: "user", content: "what exactly is a monad?" }] });
    const embedder = new FakeEmbedder({
      [promptKey(first)]: [1, 0, 0],
      [promptKey(second)]: [0.99, 0.1, 0],
    });

    const { db, gateway, upstream } = harness({
      replies: { json: completion("a monad is a burrito", USAGE) },
      embedder,
    });

    await gateway.handle({ request: first, project: "default", headers: {} });
    const response = await gateway.handle({ request: second, project: "default", headers: {} });

    expect(upstream.requests).toHaveLength(1);
    expect(response.meta.cacheKind).toBe("semantic");
    db.close();
  });

  it("never caches a volatile question", async () => {
    const { db, gateway, upstream } = harness({
      replies: { json: completion("v22.14", USAGE) },
    });
    const request = chatRequest({
      messages: [{ role: "user", content: "what is the latest node release?" }],
    });

    await gateway.handle({ request, project: "default", headers: {} });
    const second = await gateway.handle({ request, project: "default", headers: {} });

    expect(upstream.requests).toHaveLength(2);
    expect(second.meta.cacheKind).toBe("none");
    expect(second.headers["x-openarc-cache-reason"]).toBe("volatile prompt");
    db.close();
  });

  it("bypasses the cache when the client asks", async () => {
    const { db, gateway, upstream } = harness({
      replies: { json: completion("fresh", USAGE) },
    });
    const request = chatRequest({ messages: [{ role: "user", content: "what is a monad?" }] });

    await gateway.handle({ request, project: "default", headers: {} });
    await gateway.handle({
      request,
      project: "default",
      headers: { "x-openarc-no-cache": "1" },
    });

    expect(upstream.requests).toHaveLength(2);
    db.close();
  });

  it("still forwards tool-calling requests but never caches them", async () => {
    const { db, gateway, upstream } = harness({
      replies: { json: completion("used a tool", USAGE) },
    });
    const request = chatRequest({
      messages: [{ role: "user", content: "search the docs" }],
      tools: [{ type: "function", function: { name: "search" } }],
    });

    await gateway.handle({ request, project: "default", headers: {} });
    const second = await gateway.handle({ request, project: "default", headers: {} });

    expect(upstream.requests).toHaveLength(2);
    expect(upstream.sentBodies()[0]?.tools).toHaveLength(1);
    expect(second.meta.cacheKind).toBe("none");
    db.close();
  });

  it("refuses to spend once the daily budget is gone", async () => {
    const { db, gateway, ledger, upstream } = harness({
      replies: { json: completion("ok", { prompt_tokens: 900, completion_tokens: 200, total_tokens: 1100 }) },
      dailyTokenCap: 1000,
    });

    await gateway.handle({ request: chatRequest(), project: "default", headers: {} });
    const blocked = await gateway.handle({ request: chatRequest(), project: "default", headers: {} });

    expect(blocked.status).toBe(429);
    expect(upstream.requests).toHaveLength(1);
    expect((blocked.json as { error: { type: string } }).error.type).toBe("budget_exceeded");
    expect((await ledger.summary()).blocked).toBe(1);
    db.close();
  });

  it("passes an upstream failure through and records it", async () => {
    const { db, gateway, ledger, upstream } = harness({
      replies: { status: 500, json: { error: { message: "model exploded", type: "server_error" } } },
    });

    const response = await gateway.handle({
      request: chatRequest(),
      project: "default",
      headers: {},
    });

    expect(response.status).toBe(500);
    expect(upstream.requests).toHaveLength(1);
    const summary = await ledger.summary();
    expect(summary.requests).toBe(1);
    expect(summary.blocked).toBe(0);
    db.close();
  });

  it("estimates tokens when the upstream omits usage", async () => {
    const { db, gateway, ledger } = harness({
      replies: { json: completion("a fairly long answer with many words in it") },
    });

    await gateway.handle({ request: chatRequest(), project: "default", headers: {} });
    const summary = await ledger.summary();
    expect(summary.promptTokens).toBeGreaterThan(0);
    expect(summary.completionTokens).toBeGreaterThan(0);
    db.close();
  });

  it("always forwards when the cache is disabled", async () => {
    const { db, gateway, upstream } = harness({
      replies: { json: completion("ok", USAGE) },
      cacheEnabled: false,
    });
    const request = chatRequest();

    await gateway.handle({ request, project: "default", headers: {} });
    const second = await gateway.handle({ request, project: "default", headers: {} });

    expect(upstream.requests).toHaveLength(2);
    expect(second.meta.cacheReason).toBe("cache disabled");
    db.close();
  });

  it("tags the ledger with what a cache hit would have cost on a paid API", async () => {
    const { db, gateway, ledger } = harness({
      replies: { json: completion("answer", { prompt_tokens: 1_000_000, completion_tokens: 1_000_000, total_tokens: 2_000_000 }) },
    });
    const request = chatRequest({ model: "gpt-4o-mini" });

    await gateway.handle({ request, project: "default", headers: {} });
    await gateway.handle({ request, project: "default", headers: {} });

    const summary = await ledger.summary();
    expect(summary.estimatedCostAvoidedUsd).toBeCloseTo(0.75, 2);
    db.close();
  });
});
