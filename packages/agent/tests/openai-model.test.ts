import { describe, expect, it } from "vitest";
import {
  OpenAiChatModel,
  OpenAiEmbedder,
  toOpenAiMessages,
} from "../src/adapters/llm/openai/OpenAiChatModel";
import type { ChatRequest } from "../src/domain/ports/chat";
import { collect, dataEvent, json, recorder, sse } from "./helpers/llm";

function request(overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    model: "gpt-test",
    messages: [{ role: "user", content: "hi" }],
    tools: [],
    temperature: 0.3,
    numCtx: 8192,
    ...overrides,
  };
}

describe("openai-compatible chat model", () => {
  it("streams text and usage and maps the request", async () => {
    const { calls, fetch } = recorder(
      sse([
        dataEvent({ choices: [{ delta: { content: "Hel" } }] }),
        dataEvent({ choices: [{ delta: { content: "lo" } }] }),
        dataEvent({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 2 } }),
        "data: [DONE]\n\n",
      ]),
    );
    const model = new OpenAiChatModel({
      baseUrl: "https://api.test/v1/",
      apiKey: "sk-secret",
      fetch,
    });

    const chunks = await collect(
      model.chat(
        request({
          messages: [
            { role: "system", content: "be nice" },
            { role: "user", content: "hi" },
            {
              role: "assistant",
              content: "",
              toolCalls: [{ id: "call_1", name: "fs_read", args: { path: "a.txt" } }],
            },
            { role: "tool", content: "contents", toolName: "fs_read", toolCallId: "call_1" },
          ],
          tools: [{ name: "fs_read", description: "read a file", parameters: { type: "object" } }],
        }),
      ),
    );

    expect(chunks).toEqual([
      { type: "text", text: "Hel" },
      { type: "text", text: "lo" },
      { type: "usage", usage: { promptTokens: 12, completionTokens: 2 } },
    ]);

    expect(calls[0]?.url).toBe("https://api.test/v1/chat/completions");
    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: "gpt-test",
      stream: true,
      stream_options: { include_usage: true },
      temperature: 0.3,
    });
    const messages = body["messages"] as Array<Record<string, unknown>>;
    expect(messages[0]).toEqual({ role: "system", content: "be nice" });
    expect(messages[2]).toMatchObject({
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "fs_read", arguments: '{"path":"a.txt"}' },
        },
      ],
    });
    expect(messages[3]).toEqual({ role: "tool", tool_call_id: "call_1", content: "contents" });

    const tools = body["tools"] as Array<Record<string, unknown>>;
    expect(tools[0]).toEqual({
      type: "function",
      function: { name: "fs_read", description: "read a file", parameters: { type: "object" } },
    });
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer sk-secret");
  });

  it("reassembles streamed tool-call fragments", async () => {
    const { fetch } = recorder(
      sse([
        dataEvent({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: "call_9", function: { name: "fs_read", arguments: '{"pa' } },
                ],
              },
            },
          ],
        }),
        dataEvent({
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, function: { arguments: 'th":"a.txt"}' } }],
              },
            },
          ],
        }),
        dataEvent({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 7 } }),
        "data: [DONE]\n\n",
      ]),
    );
    const model = new OpenAiChatModel({ baseUrl: "https://api.test/v1", apiKey: "k", fetch });

    const chunks = await collect(model.chat(request()));

    expect(chunks).toEqual([
      {
        type: "tool_calls",
        calls: [{ id: "call_9", name: "fs_read", args: { path: "a.txt" } }],
      },
      { type: "usage", usage: { promptTokens: 5, completionTokens: 7 } },
    ]);
  });

  it("surfaces auth errors without leaking the key", async () => {
    const { fetch } = recorder(json({ error: { message: "bad key" } }, 401));
    const model = new OpenAiChatModel({
      baseUrl: "https://api.test/v1",
      apiKey: "sk-secret",
      fetch,
    });

    let message = "";
    try {
      await collect(model.chat(request()));
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain("rejected the API key");
    expect(message).not.toContain("sk-secret");
  });

  it("lists models and describes them from configuration", async () => {
    const { calls, fetch } = recorder(
      json({ data: [{ id: "zeta" }, { id: "alpha" }, {}] }),
    );
    const model = new OpenAiChatModel({
      baseUrl: "https://api.test/v1",
      apiKey: "k",
      defaultContextLength: 64_000,
      fetch,
    });

    await expect(model.listModels()).resolves.toEqual([
      { name: "alpha", sizeBytes: 0 },
      { name: "zeta", sizeBytes: 0 },
    ]);
    await expect(model.describe("alpha")).resolves.toEqual({
      name: "alpha",
      sizeBytes: 0,
      contextLength: 64_000,
      family: "cloud",
    });
    expect(calls[0]?.url).toBe("https://api.test/v1/models");
  });

  it("converts missing tool-call ids by pairing tool messages in order", () => {
    const messages = toOpenAiMessages([
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "a", name: "one", args: {} },
          { id: "b", name: "two", args: {} },
        ],
      },
      { role: "tool", content: "first", toolName: "one" },
      { role: "tool", content: "second", toolName: "two" },
    ]);

    expect(messages[1]).toEqual({ role: "tool", tool_call_id: "a", content: "first" });
    expect(messages[2]).toEqual({ role: "tool", tool_call_id: "b", content: "second" });
  });
});

describe("openai-compatible embedder", () => {
  it("sorts embedding vectors by index", async () => {
    const { calls, fetch } = recorder(
      json({
        data: [
          { embedding: [0.1, 0.2], index: 1 },
          { embedding: [0.3, 0.4], index: 0 },
        ],
      }),
    );
    const embedder = new OpenAiEmbedder({
      baseUrl: "https://api.test/v1/",
      apiKey: "k",
      model: "text-embedding-3-small",
      dimensions: 2,
      fetch,
    });

    const vectors = await embedder.embed(["a", "b"]);

    expect(vectors.map((vector) => [...vector].map((value) => Number(value.toFixed(1))))).toEqual([
      [0.3, 0.4],
      [0.1, 0.2],
    ]);
    expect(embedder.model).toBe("text-embedding-3-small");
    expect(embedder.dimensions).toBe(2);
    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect(body).toEqual({ model: "text-embedding-3-small", input: ["a", "b"] });
  });

  it("reports availability from the models endpoint", async () => {
    const available = new OpenAiEmbedder({
      baseUrl: "https://api.test/v1",
      apiKey: "k",
      model: "text-embedding-3-small",
      fetch: recorder(json({ data: [] })).fetch,
    });
    await expect(available.available()).resolves.toBe(true);

    const missing = new OpenAiEmbedder({
      baseUrl: "https://api.test/v1",
      apiKey: "",
      model: "text-embedding-3-small",
      fetch: recorder(json({ error: "no" }, 401)).fetch,
    });
    await expect(missing.available()).resolves.toBe(false);
  });
});
