import type { ChatChunk } from "../../src/domain/ports/chat";
import type { FetchLike } from "../../src/adapters/llm/sse";

export interface RecordedCall {
  url: string;
  init: RequestInit | undefined;
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function sse(events: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events) controller.enqueue(encoder.encode(event));
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

export function dataEvent(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

export function namedEvent(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

export function recorder(
  ...responses: Array<Response | ((call: RecordedCall) => Response)>
): { calls: RecordedCall[]; fetch: FetchLike } {
  const calls: RecordedCall[] = [];
  let index = 0;
  const fetchImpl: FetchLike = async (url, init) => {
    const call = { url, init };
    calls.push(call);
    const response = responses[index];
    index += 1;
    if (!response) throw new Error(`unexpected fetch: ${url}`);
    return typeof response === "function" ? response(call) : response;
  };
  return { calls, fetch: fetchImpl };
}

export async function collect(stream: AsyncIterable<ChatChunk>): Promise<ChatChunk[]> {
  const chunks: ChatChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}
