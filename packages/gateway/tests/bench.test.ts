import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createGatewayServer } from "../src/adapters/http/server";
import { createRuntime, type GatewayRuntime } from "../src/composition";
import { loadConfig } from "../src/config";
import { runBench } from "../src/bench/run";
import { DEFAULT_WORKLOAD, parseWorkload } from "../src/bench/workload";
import { FakeEmbedder } from "./helpers/fakes";

let upstream: Server | undefined;
let gateway: Server | undefined;
let runtime: GatewayRuntime | undefined;

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
}

async function startStubUpstream(options: { dropFirstConnections?: number } = {}): Promise<string> {
  let drops = options.dropFirstConnections ?? 0;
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
            { index: 0, message: { role: "assistant", content: "stub answer" }, finish_reason: "stop" },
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
  it("measures direct, cold, and warm phases and reports cache hits", async () => {
    const upstreamUrl = await startStubUpstream();
    const config = {
      ...loadConfig({ OPENARC_HOME: "/tmp/openarc-bench-test" }),
      database: ":memory:",
      upstreamUrl,
    };
    runtime = createRuntime(config, { embedder: new FakeEmbedder({}, false) });
    gateway = createGatewayServer({
      gateway: runtime.gateway,
      ledger: runtime.ledger,
      upstream: runtime.upstream,
      cacheStats: () => runtime!.cacheStore.stats(new Date()),
    });
    const port = await listen(gateway);

    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await runBench({
      model: "stub-model",
      upstream: upstreamUrl,
      url: `http://127.0.0.1:${port}/v1`,
      limit: 4,
      json: true,
    });

    const json = logs.map((line) => line.trim()).find((line) => line.startsWith("{"));
    expect(json).toBeDefined();
    const result = JSON.parse(json!) as {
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
    const config = {
      ...loadConfig({ OPENARC_HOME: "/tmp/openarc-bench-test" }),
      database: ":memory:",
      upstreamUrl,
    };
    runtime = createRuntime(config, { embedder: new FakeEmbedder({}, false) });
    gateway = createGatewayServer({
      gateway: runtime.gateway,
      ledger: runtime.ledger,
      upstream: runtime.upstream,
      cacheStats: () => runtime!.cacheStore.stats(new Date()),
    });
    const port = await listen(gateway);

    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await runBench({
      model: "stub-model",
      upstream: upstreamUrl,
      url: `http://127.0.0.1:${port}/v1`,
      limit: 2,
      json: true,
    });

    const json = logs.map((line) => line.trim()).find((line) => line.startsWith("{"));
    const result = JSON.parse(json!) as { direct: { requests: number }; warm: { cacheHits: number } };
    expect(result.direct.requests).toBe(2);
    expect(result.warm.cacheHits).toBe(2);
  });
});
