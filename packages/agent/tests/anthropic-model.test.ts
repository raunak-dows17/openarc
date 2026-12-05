import { describe, expect, it } from "vitest";
import {
  AnthropicChatModel,
  toAnthropicMessages,
} from "../src/adapters/llm/anthropic/AnthropicChatModel";
import type { ChatRequest } from "../src/domain/ports/chat";
import { collect, json, namedEvent, recorder, sse } from "./helpers/llm";

function request(overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    model: "claude-test",
    messages: [{ role: "user", content: "hi" }],
    tools: [],
    temperature: 0.3,
    numCtx: 8192,
    ...overrides,
  };
}

describe("anthropic chat model", () => {
  it("streams text, usage, and maps the native request", async () => {
    const { calls, fetch } = recorder(
      sse([
        namedEvent("message_start", {
          type: "message_start",
          message: { usage: { input_tokens: 11 } },
        }),
        namedEvent("content_block_start", {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        }),
        namedEvent("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Hi" },
        }),
        namedEvent("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: " there" },
        }),
        namedEvent("content_block_stop", { type: "content_block_stop", index: 0 }),
        namedEvent("message_delta", {
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 3 },
        }),
        namedEvent("message_stop", { type: "message_stop" }),
      ]),
    );
    const model = new AnthropicChatModel({
      baseUrl: "https://api.test/v1/",
      apiKey: "sk-ant-secret",
      fetch,
    });

    const chunks = await collect(
      model.chat(
        request({
          temperature: 1.5,
          messages: [
            { role: "system", content: "be precise" },
            { role: "user", content: "hi" },
          ],
          tools: [
            {
              name: "fs_read",
              description: "read a file",
              parameters: { type: "object", properties: { path: { type: "string" } } },
            },
          ],
        }),
      ),
    );

    expect(chunks).toEqual([
      { type: "text", text: "Hi" },
      { type: "text", text: " there" },
      { type: "usage", usage: { promptTokens: 11, completionTokens: 3 } },
    ]);

    expect(calls[0]?.url).toBe("https://api.test/v1/messages");
    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: "claude-test",
      max_tokens: 4096,
      temperature: 1,
      stream: true,
      system: "be precise",
    });
    expect(body["messages"]).toEqual([{ role: "user", content: [{ type: "text", text: "hi" }] }]);
    expect(body["tools"]).toEqual([
      {
        name: "fs_read",
        description: "read a file",
        input_schema: { type: "object", properties: { path: { type: "string" } } },
      },
    ]);
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("sk-ant-secret");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
  });

  it("reassembles streamed tool_use input", async () => {
    const { fetch } = recorder(
      sse([
        namedEvent("message_start", {
          type: "message_start",
          message: { usage: { input_tokens: 9 } },
        }),
        namedEvent("content_block_start", {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: "toolu_1", name: "fs_read" },
        }),
        namedEvent("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json: '{"path":' },
        }),
        namedEvent("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json: '"a.txt"}' },
        }),
        namedEvent("content_block_stop", { type: "content_block_stop", index: 0 }),
        namedEvent("message_delta", {
          type: "message_delta",
          usage: { output_tokens: 12 },
        }),
        namedEvent("message_stop", { type: "message_stop" }),
      ]),
    );
    const model = new AnthropicChatModel({ baseUrl: "https://api.test/v1", apiKey: "k", fetch });

    const chunks = await collect(model.chat(request()));

    expect(chunks).toEqual([
      {
        type: "tool_calls",
        calls: [{ id: "toolu_1", name: "fs_read", args: { path: "a.txt" } }],
      },
      { type: "usage", usage: { promptTokens: 9, completionTokens: 12 } },
    ]);
  });

  it("groups tool results into one user message and keeps tool_use blocks", () => {
    const converted = toAnthropicMessages([
      { role: "system", content: "rules" },
      { role: "user", content: "read both" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "a", name: "fs_read", args: { path: "a" } },
          { id: "b", name: "fs_read", args: { path: "b" } },
        ],
      },
      { role: "tool", content: "A", toolName: "fs_read", toolCallId: "a" },
      { role: "tool", content: "B", toolName: "fs_read", toolCallId: "b" },
      { role: "assistant", content: "done" },
    ]);

    expect(converted.system).toBe("rules");
    expect(converted.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "read both" }] },
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "a", name: "fs_read", input: { path: "a" } },
          { type: "tool_use", id: "b", name: "fs_read", input: { path: "b" } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "a", content: "A" },
          { type: "tool_result", tool_use_id: "b", content: "B" },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "done" }] },
    ]);
  });

  it("surfaces stream errors and auth failures without leaking the key", async () => {
    const streamError = new AnthropicChatModel({
      baseUrl: "https://api.test/v1",
      apiKey: "k",
      fetch: recorder(
        sse([
          namedEvent("error", {
            type: "error",
            error: { type: "overloaded_error", message: "Overloaded" },
          }),
        ]),
      ).fetch,
    });
    await expect(collect(streamError.chat(request()))).rejects.toThrow(/Overloaded/);

    const auth = new AnthropicChatModel({
      baseUrl: "https://api.test/v1",
      apiKey: "sk-ant-secret",
      fetch: recorder(json({ error: { message: "bad key" } }, 401)).fetch,
    });
    let message = "";
    try {
      await collect(auth.chat(request()));
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("rejected the API key");
    expect(message).not.toContain("sk-ant-secret");
  });

  it("lists models from the native endpoint", async () => {
    const { calls, fetch } = recorder(
      json({ data: [{ id: "claude-b" }, { id: "claude-a" }] }),
    );
    const model = new AnthropicChatModel({ baseUrl: "https://api.test/v1", apiKey: "k", fetch });

    await expect(model.listModels()).resolves.toEqual([
      { name: "claude-a", sizeBytes: 0 },
      { name: "claude-b", sizeBytes: 0 },
    ]);
    expect(calls[0]?.url).toBe("https://api.test/v1/models?limit=1000");
  });
});
