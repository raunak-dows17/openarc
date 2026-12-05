/** Minimal Server-Sent Events helpers. The gateway only needs `data:` frames. */

export interface SseFrame {
  data: string;
}

export async function* readSse(stream: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      // Some servers frame with CRLF; normalise so "\n\n" is the only boundary.
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const raw = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = raw
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (data) yield { data };
        boundary = buffer.indexOf("\n\n");
      }
    }
    const tail = buffer.trim();
    if (tail.startsWith("data:")) yield { data: tail.slice(5).trimStart() };
  } finally {
    reader.releaseLock();
  }
}

export function encodeSse(data: string): Uint8Array {
  return new TextEncoder().encode(`data: ${data}\n\n`);
}

export const SSE_DONE = "[DONE]";

/** Rebuilds an OpenAI-style stream from a cached answer. */
export function replayStream(
  model: string,
  content: string,
  usage: { promptTokens: number; completionTokens: number; totalTokens: number },
  id: string,
  created: number,
): ReadableStream<Uint8Array> {
  const frames = [
    {
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }],
    },
    {
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: {
        prompt_tokens: usage.promptTokens,
        completion_tokens: usage.completionTokens,
        total_tokens: usage.totalTokens,
      },
    },
    SSE_DONE,
  ];

  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encodeSse(typeof frame === "string" ? frame : JSON.stringify(frame)));
      }
      controller.close();
    },
  });
}
