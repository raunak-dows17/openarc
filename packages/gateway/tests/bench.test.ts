import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createGatewayServer } from "../src/adapters/http/server";
import { createRuntime, type GatewayRuntime } from "../src/composition";
import { loadConfig } from "../src/config";
import { runBench } from "../src/bench/run";
import { DEFAULT_WORKLOAD, parseWorkload } from "../src/bench/workload";
import { promptKey } from "../src/domain/prompt";
import { FakeEmbedder } from "./helpers/fakes";

let upstream: Server | undefined;
let gateway: Server | undefined;
let runtime: GatewayRuntime | undefined;

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
}

async function startStubUpstream(
  options: { dropFirstConnections?: number; content?: string } = {},
): Promise<string> {
  let drops = options.dropFirstConnections ?? 0;
  const content = options.content ?? "stub answer";
  upstream = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      if (drops > 0) {
        drops -= 1;
        request.socket.destroy();
        return;
      }
      const parsed = JSON.parse(body || "{}") as { model?: string };
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          id: "stub",
          object: "chat.completion",
          created: 1,
          model: parsed.model ?? "stub",
          choices: [
            { index: 0, message: { role: "assistant", content }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
      );
    });
  });
  const port = await listen(upstream);
  return `http://127.0.0.1:${port}/v1`;
}

afterEach(async () => {
  vi.restoreAllMocks();
  if (gateway) await new Promise<void>((resolve) => gateway!.close(() => resolve()));
  if (upstream) await new Promise<void>((resolve) => upstream!.close(() => resolve()));
  runtime?.close();
  gateway = undefined;
  upstream = undefined;
  runtime = undefined;
});

describe("workload", () => {
  it("parses plain strings and objects", () => {
    expect(parseWorkload('["a","b"]')).toEqual([
      { id: "p1", prompt: "a" },
      { id: "p2", prompt: "b" },
    ]);
    expect(parseWorkload('{"prompts":[{"id":"x","prompt":"hello","containsPii":true}]}')).toEqual([
      { id: "x", prompt: "hello", containsPii: true },
    ]);
  });

  it("rejects malformed workloads", () => {
    expect(() => parseWorkload("{}")).toThrow(/JSON array/);
    expect(() => parseWorkload('[{"prompt":"  "}]')).toThrow(/non-empty/);
  });

  it("ships a default workload with reworded pairs and PII prompts", () => {
    expect(DEFAULT_WORKLOAD.some((entry) => entry.variantOf)).toBe(true);
    expect(DEFAULT_WORKLOAD.some((entry) => entry.containsPii)).toBe(true);
  });
});

describe("bench", () => {
  async function startGateway(
    upstreamUrl: string,
    embedder: FakeEmbedder = new FakeEmbedder({}, false),
  ): Promise<string> {
    const config = {
      ...loadConfig({ OPENARC_HOME: "/tmp/openarc-bench-test" }),
      database: ":memory:",
      upstreamUrl,
    };
    runtime = createRuntime(config, { embedder });
    gateway = createGatewayServer({
      gateway: runtime.gateway,
      ledger: runtime.ledger,
      upstream: runtime.upstream,
      cacheStats: () => runtime!.cacheStore.stats(new Date()),
    });
    const port = await listen(gateway);
    return `http://127.0.0.1:${port}/v1`;
  }

  function captureOutput(): string[] {
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    return logs;
  }

  function readSummary(logs: string[]): Record<string, unknown> {
    const json = logs.map((line) => line.trim()).find((line) => line.startsWith("{"));
    expect(json).toBeDefined();
    return JSON.parse(json!) as Record<string, unknown>;
  }

  it("measures direct, cold, and warm phases and reports cache hits", async () => {
    const upstreamUrl = await startStubUpstream();
    const url = await startGateway(upstreamUrl);
    const logs = captureOutput();

    await runBench({ model: "stub-model", upstream: upstreamUrl, url, limit: 4, json: true });

    const result = readSummary(logs) as unknown as {
      prompts: number;
      direct: { requests: number; totalTokens: number };
      cold: { requests: number; cacheHits: number };
      warm: { requests: number; cacheHits: number; leaked: number };
      tokensAvoided: number;
    };

    expect(result.prompts).toBe(4);
    expect(result.direct.requests).toBe(4);
    expect(result.cold.cacheHits).toBe(0);
    expect(result.warm.cacheHits).toBe(4);
    expect(result.warm.leaked).toBe(0);
    expect(result.tokensAvoided).toBeGreaterThan(0);
  });

  it("retries a dropped upstream connection instead of failing the run", async () => {
    const upstreamUrl = await startStubUpstream({ dropFirstConnections: 2 });
    const url = await startGateway(upstreamUrl);
    const logs = captureOutput();

    await runBench({ model: "stub-model", upstream: upstreamUrl, url, limit: 2, json: true });

    const result = readSummary(logs) as unknown as {
      direct: { requests: number };
      warm: { cacheHits: number };
    };
    expect(result.direct.requests).toBe(2);
    expect(result.warm.cacheHits).toBe(2);
  });

  it("keeps going when a prompt never answers, and reports it", async () => {
    // A model server that kills every connection: this is the failure that used
    // to discard a ten-minute run.
    upstream = createServer((request) => {
      request.resume();
      request.on("end", () => request.socket.destroy());
    });
    const upstreamUrl = `http://127.0.0.1:${await listen(upstream)}/v1`;
    const url = await startGateway(upstreamUrl);
    const logs = captureOutput();

    await runBench({
      model: "stub-model",
      upstream: upstreamUrl,
      url,
      limit: 1,
      retryDelayMs: 0,
      json: true,
    });

    const result = readSummary(logs) as unknown as {
      direct: { requests: number; errors: number };
      failures: { direct: Array<{ id: string; error: string }> };
    };
    expect(result.direct.requests).toBe(0);
    expect(result.direct.errors).toBe(1);
    expect(result.failures.direct[0]?.id).toBe(DEFAULT_WORKLOAD[0]?.id);
    expect(result.failures.direct[0]?.error).toMatch(/after 3 attempts/);
  });

  it("proves a reworded question hits the semantic path", async () => {
    const seed = DEFAULT_WORKLOAD[0]!;
    const probe = DEFAULT_WORKLOAD.find((entry) => entry.probe)!;
    const key = (text: string) =>
      promptKey({ model: "stub-model", messages: [{ role: "user", content: text }] });

    const upstreamUrl = await startStubUpstream();
    const url = await startGateway(
      upstreamUrl,
      // Seed and probe embed to the same vector: a hit can only come from the
      // similarity search, because the probe text was never stored.
      new FakeEmbedder({ [key(seed.prompt)]: [1, 0, 0], [key(probe.prompt)]: [1, 0, 0] }, true),
    );
    const logs = captureOutput();

    await runBench({ model: "stub-model", upstream: upstreamUrl, url, limit: 1, json: true });

    const result = readSummary(logs) as unknown as {
      semantic: { requests: number; cacheHits: number; avgSimilarity: number };
    };
    expect(result.semantic.requests).toBe(1);
    expect(result.semantic.cacheHits).toBe(1);
    expect(result.semantic.avgSimilarity).toBe(1);
  });

  it("calls out empty answers instead of blaming the cache", async () => {
    // A reasoning model that spends its whole budget thinking returns no
    // content, so there is nothing to cache. The bench must say so: a silent
    // 0% hit rate looks like a broken cache.
    const upstreamUrl = await startStubUpstream({ content: "" });
    const url = await startGateway(upstreamUrl);
    const logs = captureOutput();
    const warnings: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      warnings.push(String(chunk));
      return true;
    });

    await runBench({ model: "stub-model", upstream: upstreamUrl, url, limit: 1 });

    // The gateway warns once, on stderr, that it declined to cache.
    expect(warnings.join("")).toMatch(/not cached/);

    // The summary is styled with ANSI codes; strip them before matching text.
    const text = logs.join("\n").replace(/\u001b\[[0-9;]*m/g, "");
    expect(text).toMatch(/empty answers\s+[1-9]\d*/);
    expect(text).toMatch(/no content/);
    expect(text).toMatch(/--reasoning-effort none/);
  });
});
