import { describe, expect, it } from "vitest";
import { SSE_DONE, encodeSse, readSse, replayStream } from "../src/application/sse";
import { sseStream, streamOf } from "./helpers/fakes";

async function framesOf(stream: ReadableStream<Uint8Array>): Promise<string[]> {
  const frames: string[] = [];
  for await (const frame of readSse(stream)) frames.push(frame.data);
  return frames;
}

describe("sse", () => {
  it("splits several frames delivered in one chunk", async () => {
    const frames = await framesOf(sseStream(["one", "two", SSE_DONE]));
    expect(frames).toEqual(["one", "two", SSE_DONE]);
  });

  it("handles CRLF framing", async () => {
    const frames = await framesOf(streamOf("data: one\r\n\r\ndata: two\r\n\r\n"));
    expect(frames).toEqual(["one", "two"]);
  });

  it("reassembles a frame split across chunks", async () => {
    const first = new TextEncoder().encode('data: {"a":');
    const second = new TextEncoder().encode('1}\n\n');
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(first);
        controller.enqueue(second);
        controller.close();
      },
    });
    expect(await framesOf(stream)).toEqual(['{"a":1}']);
  });

  it("ignores comments and non-data fields", async () => {
    const frames = await framesOf(streamOf(": keep-alive\nid: 7\ndata: payload\n\n"));
    expect(frames).toEqual(["payload"]);
  });

  it("encodes frames with the expected terminator", () => {
    expect(new TextDecoder().decode(encodeSse("x"))).toBe("data: x\n\n");
  });
});

describe("cache replay", () => {
  it("emits an OpenAI-shaped stream ending in [DONE]", async () => {
    const stream = replayStream(
      "qwen3:8b",
      "cached answer",
      { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      "cache-abc",
      1_700_000_000,
    );
    const frames = await framesOf(stream);

    expect(frames).toHaveLength(3);
    const first = JSON.parse(frames[0]!) as {
      id: string;
      choices: Array<{ delta: { content: string } }>;
    };
    expect(first.id).toBe("cache-abc");
    expect(first.choices[0]?.delta.content).toBe("cached answer");

    const second = JSON.parse(frames[1]!) as {
      choices: Array<{ finish_reason: string }>;
      usage: { total_tokens: number };
    };
    expect(second.choices[0]?.finish_reason).toBe("stop");
    expect(second.usage.total_tokens).toBe(15);
    expect(frames[2]).toBe(SSE_DONE);
  });
});
