import type { CacheEntry, CacheMatch, ChatRequest, LedgerEntry, LedgerSummary } from "./types";

export interface Clock {
  now(): Date;
}

export interface UpstreamRequest {
  path: string;
  body: ChatRequest | undefined;
  headers: Record<string, string>;
  signal?: AbortSignal;
}

export interface UpstreamResponse {
  status: number;
  headers: Record<string, string>;
  body: ReadableStream<Uint8Array> | null;
}

/** Anything that speaks the OpenAI chat API: Ollama, OpenAI, OpenRouter, vLLM. */
export interface UpstreamClient {
  readonly name: string;
  readonly baseUrl: string;
  /** True when inference runs on this machine, so per-token cost is zero. */
  readonly local: boolean;
  send(request: UpstreamRequest): Promise<UpstreamResponse>;
}

export interface LedgerQuery {
  since?: Date;
  project?: string;
}

export interface Ledger {
  record(entry: LedgerEntry): Promise<void>;
  summary(query?: LedgerQuery): Promise<LedgerSummary>;
  tokensSince(project: string, since: Date): Promise<number>;
}

export interface CacheStore {
  findExact(hash: string, model: string, now: Date): Promise<CacheEntry | undefined>;
  findSimilar(
    vector: Float32Array,
    model: string,
    threshold: number,
    now: Date,
    limit?: number,
  ): Promise<CacheMatch[]>;
  save(entry: CacheEntry): Promise<void>;
  touch(id: string): Promise<void>;
  clear(): Promise<number>;
  stats(now: Date): Promise<{ entries: number; expired: number; hits: number }>;
}

export interface Embedder {
  readonly model: string;
  available(): Promise<boolean>;
  embed(texts: string[]): Promise<Float32Array[]>;
}
