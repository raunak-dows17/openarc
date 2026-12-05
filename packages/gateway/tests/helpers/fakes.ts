import type { Clock, Embedder, UpstreamClient, UpstreamRequest, UpstreamResponse } from "../../src/domain/ports";
import type { ChatRequest } from "../../src/domain/types";

export function streamOf(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

export function sseStream(frames: string[]): ReadableStream<Uint8Array> {
  return streamOf(frames.map((frame) => `data: ${frame}\n\n`).join(""));
}

export interface FakeReply {
  status?: number;
  json?: unknown;
  frames?: string[];
}

export type ReplySource = FakeReply | FakeReply[] | ((request: UpstreamRequest) => FakeReply);

/** Records what the gateway sent upstream and replies with canned data. */
export class FakeUpstream implements UpstreamClient {
  readonly name = "fake";
  readonly baseUrl = "http://fake.local/v1";
  readonly local = true;
  readonly requests: UpstreamRequest[] = [];

  constructor(private readonly replies: ReplySource) {}

  async send(request: UpstreamRequest): Promise<UpstreamResponse> {
    this.requests.push(request);
    const reply =
      typeof this.replies === "function"
        ? this.replies(request)
        : Array.isArray(this.replies)
          ? (this.replies[Math.min(this.requests.length - 1, this.replies.length - 1)] ?? {})
          : this.replies;

    const status = reply.status ?? 200;
    const body = reply.frames
      ? sseStream(reply.frames)
      : streamOf(JSON.stringify(reply.json ?? {}));

    return {
      status,
      headers: { "content-type": reply.frames ? "text/event-stream" : "application/json" },
      body,
    };
  }

  /** Bodies the gateway forwarded, in order. */
  sentBodies(): ChatRequest[] {
    return this.requests.map((request) => request.body).filter((body): body is ChatRequest => !!body);
  }
}

export class FakeEmbedder implements Embedder {
  readonly model = "fake-embed";
  availableCalls = 0;

  constructor(
    private readonly vectors: Record<string, number[]> = {},
    private readonly isAvailable = true,
    private readonly fallback: number[] = [0, 0, 1],
  ) {}

  async available(): Promise<boolean> {
    this.availableCalls += 1;
    return this.isAvailable;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map((text) => Float32Array.from(this.vectors[text] ?? this.fallback));
  }
}

export class FixedClock implements Clock {
  constructor(private current: Date) {}

  now(): Date {
    return new Date(this.current);
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }

  set(date: Date): void {
    this.current = date;
  }
}

export function chatRequest(overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    model: "qwen3:8b",
    messages: [{ role: "user", content: "hello" }],
    ...overrides,
  };
}

export function completion(content: string, usage?: Record<string, number>): unknown {
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 1_700_000_000,
    model: "qwen3:8b",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    ...(usage ? { usage } : {}),
  };
}

export function chunk(content: string, finish: string | null = null): string {
  return JSON.stringify({
    id: "chatcmpl-test",
    object: "chat.completion.chunk",
    created: 1_700_000_000,
    model: "qwen3:8b",
    choices: [{ index: 0, delta: { content }, finish_reason: finish }],
  });
}
