import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  OpenAiCompatibleUpstream,
  isLocalBaseUrl,
} from "../src/adapters/upstream/openaiCompatible";
import { UpstreamError } from "../src/domain/errors";
import { chatRequest } from "./helpers/fakes";

let server: Server | undefined;

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = undefined;
});

/** A server that destroys the socket for the first `drops` requests, then answers. */
async function flakyServer(drops: number): Promise<{ url: string; attempts: () => number }> {
  let attempts = 0;
  server = createServer((request, response) => {
    attempts += 1;
    request.resume();
    request.on("end", () => {
      if (attempts <= drops) {
        request.socket.destroy();
        return;
      }
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}/v1`, attempts: () => attempts };
}

function answeringServer(): Promise<{ url: string; attempts: () => number }> {
  return flakyServer(0);
}

describe("local upstream detection", () => {
  it("recognises loopback and .local hosts", () => {
    expect(isLocalBaseUrl("http://127.0.0.1:11434/v1")).toBe(true);
    expect(isLocalBaseUrl("http://localhost:8080/v1")).toBe(true);
    expect(isLocalBaseUrl("http://my-box.local:11434/v1")).toBe(true);
    expect(isLocalBaseUrl("https://api.openai.com/v1")).toBe(false);
    expect(isLocalBaseUrl("not a url")).toBe(false);
  });

  it("names a local upstream after the tool it fronts", () => {
    expect(new OpenAiCompatibleUpstream({ baseUrl: "http://127.0.0.1:11434/v1" }).name).toBe("ollama");
    expect(new OpenAiCompatibleUpstream({ baseUrl: "https://openrouter.ai/api/v1" }).name).toBe(
      "openrouter.ai",
    );
  });
});

describe("upstream client", () => {
  it("forwards the body and returns status, headers, and body", async () => {
    const { url, attempts } = await answeringServer();
    const upstream = new OpenAiCompatibleUpstream({ baseUrl: url });

    const response = await upstream.send({
      path: "/chat/completions",
      body: chatRequest(),
      headers: {},
    });

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("application/json");
    expect(await new Response(response.body).text()).toContain('"ok":true');
    expect(attempts()).toBe(1);
  });

  it("retries once after a dropped connection", async () => {
    const { url, attempts } = await flakyServer(1);
    const upstream = new OpenAiCompatibleUpstream({ baseUrl: url, retries: 1 });

    const response = await upstream.send({
      path: "/chat/completions",
      body: chatRequest(),
      headers: {},
    });

    expect(response.status).toBe(200);
    expect(attempts()).toBe(2);
  });

  it("gives up with a 502 once retries are exhausted", async () => {
    const { url, attempts } = await flakyServer(5);
    const upstream = new OpenAiCompatibleUpstream({ baseUrl: url, retries: 1 });

    await expect(
      upstream.send({ path: "/chat/completions", body: chatRequest(), headers: {} }),
    ).rejects.toBeInstanceOf(UpstreamError);
    expect(attempts()).toBe(2);
  });

  it("does not retry when the client has already gone away", async () => {
    const { url, attempts } = await flakyServer(5);
    const upstream = new OpenAiCompatibleUpstream({ baseUrl: url, retries: 3 });
    const controller = new AbortController();
    controller.abort();

    await expect(
      upstream.send({
        path: "/chat/completions",
        body: chatRequest(),
        headers: {},
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(UpstreamError);
    expect(attempts()).toBe(0);
  });
});
