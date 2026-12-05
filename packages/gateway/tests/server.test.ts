import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createGatewayServer } from "../src/adapters/http/server";
import { createRuntime, type GatewayRuntime } from "../src/composition";
import { loadConfig } from "../src/config";
import { FakeEmbedder, FakeUpstream, completion, type ReplySource } from "./helpers/fakes";

const USAGE = { prompt_tokens: 15, completion_tokens: 5, total_tokens: 20 };

let runtime: GatewayRuntime;
let server: Server;
let base: string;
let upstream: FakeUpstream;

async function start(replies: ReplySource) {
  upstream = new FakeUpstream(replies);
  const config = { ...loadConfig({ OPENARC_HOME: "/tmp/openarc-test" }), database: ":memory:" };
  runtime = createRuntime(config, { upstream, embedder: new FakeEmbedder({}, false) });
  server = createGatewayServer({
    gateway: runtime.gateway,
    ledger: runtime.ledger,
    upstream: runtime.upstream,
    cacheStats: () => runtime.cacheStore.stats(new Date()),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  base = `http://127.0.0.1:${address.port}`;
}

beforeEach(() => {
  process.env["OPENARC_HOME"] = "/tmp/openarc-test";
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  runtime.close();
});

function post(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("http surface", () => {
  it("answers chat completions and reports cache status", async () => {
    await start({ json: completion("hello from the gateway", USAGE) });

    const response = await post({
      model: "qwen3:8b",
      messages: [{ role: "user", content: "hi" }],
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("x-openarc-cache")).toBe("miss");
    const body = (await response.json()) as { choices: Array<{ message: { content: string } }> };
    expect(body.choices[0]?.message.content).toBe("hello from the gateway");
  });

  it("serves a repeat from cache", async () => {
    await start({ json: completion("cached hello", USAGE) });
    const payload = { model: "qwen3:8b", messages: [{ role: "user", content: "hi" }] };

    await (await post(payload)).json();
    const second = await post(payload);

    expect(second.headers.get("x-openarc-cache")).toBe("hit");
    expect(upstream.requests).toHaveLength(1);
  });

  it("streams when the client asks", async () => {
    await start({
      frames: [
        JSON.stringify({
          id: "1",
          object: "chat.completion.chunk",
          created: 1,
          model: "qwen3:8b",
          choices: [{ index: 0, delta: { content: "streamed" }, finish_reason: null }],
        }),
        "[DONE]",
      ],
    });

    const response = await post({
      model: "qwen3:8b",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
    });

    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const text = await response.text();
    expect(text).toContain("streamed");
    expect(text).toContain("[DONE]");
  });

  it("tags requests with a project for budgets and reporting", async () => {
    await start({ json: completion("ok", USAGE) });
    await post({ model: "qwen3:8b", messages: [{ role: "user", content: "hi" }] }, {
      "x-openarc-project": "docs",
    });

    const status = (await (await fetch(`${base}/status`)).json()) as {
      summary: { byProject: Array<{ project: string }> };
    };
    expect(status.summary.byProject[0]?.project).toBe("docs");
  });

  it("exposes health and status", async () => {
    await start({ json: completion("ok", USAGE) });

    const health = (await (await fetch(`${base}/healthz`)).json()) as { status: string; local: boolean };
    expect(health.status).toBe("ok");
    expect(health.local).toBe(true);

    const status = (await (await fetch(`${base}/status?since=1h`)).json()) as {
      summary: { requests: number };
      cache: { entries: number };
    };
    expect(status.summary.requests).toBe(0);
    expect(status.cache.entries).toBe(0);
  });

  it("proxies the model list", async () => {
    await start({ json: { data: [{ id: "qwen3:8b" }] } });
    const response = await fetch(`${base}/v1/models`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("qwen3:8b");
  });

  it("rejects malformed requests", async () => {
    await start({ json: completion("ok") });

    expect((await post("not json")).status).toBe(400);
    expect((await post({ model: "qwen3:8b" })).status).toBe(400);
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });
});
