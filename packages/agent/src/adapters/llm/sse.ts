export interface SseEvent {
  event?: string;
  data: string;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

function parseBlock(raw: string): SseEvent | undefined {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  let event: string | undefined;
  const data: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon >= 0 ? line.slice(0, colon) : line;
    let value = colon >= 0 ? line.slice(colon + 1) : "";
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }

  if (data.length === 0) return event ? { event, data: "" } : undefined;
  return { ...(event ? { event } : {}), data: data.join("\n") };
}

/**
 * Reads a Server-Sent Events body. Both OpenAI and Anthropic stream with
 * blank-line-separated blocks, so the framing is shared even though the
 * payloads differ.
 */
export async function* readSse(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const drain = function* (final: boolean): Generator<SseEvent> {
    while (true) {
      const match = /\r?\n\r?\n/.exec(buffer);
      if (!match) break;
      const raw = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      const event = parseBlock(raw);
      if (event) yield event;
    }
    if (final && buffer.trim()) {
      const event = parseBlock(buffer);
      buffer = "";
      if (event) yield event;
    }
  };

  try {
    while (!signal?.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      yield* drain(false);
    }
    buffer += decoder.decode();
    if (buffer.trim()) yield* drain(true);
  } finally {
    reader.releaseLock();
  }
}
