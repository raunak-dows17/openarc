/** Shapes the gateway speaks. They mirror the OpenAI chat API so any client works unchanged. */

export interface ChatMessage {
  role: string;
  content?: string | Array<unknown> | null;
  [key: string]: unknown;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  stream?: boolean;
  tools?: unknown[];
  [key: string]: unknown;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export type CacheKind = "none" | "exact" | "semantic";

export interface LedgerEntry {
  id: string;
  project: string;
  model: string;
  upstream: string;
  cacheHit: boolean;
  cacheKind: CacheKind;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Tokens the cache saved on this request. Zero unless `cacheHit`. */
  tokensAvoided: number;
  latencyMs: number;
  redactedCount: number;
  estimatedCostUsd: number;
  /** What the cached answer would have cost on a paid API. An estimate, not a bill. */
  estimatedCostAvoidedUsd: number;
  /** False when the model has no published price, so the cost is not a real zero. */
  costKnown: boolean;
  status: number;
  error?: string;
  createdAt: Date;
}

export interface LedgerSummary {
  requests: number;
  cacheHits: number;
  cacheHitRate: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  tokensAvoided: number;
  estimatedCostUsd: number;
  estimatedCostAvoidedUsd: number;
  /** Requests whose model has no published price; excluded from the cost total. */
  unpricedRequests: number;
  /** Cached replies whose paid-equivalent price is unknown, so avoided cost is not a real zero. */
  unpricedAvoidedRequests: number;
  redactedCount: number;
  blocked: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  byModel: Array<{ model: string; requests: number; totalTokens: number }>;
  byProject: Array<{ project: string; requests: number; totalTokens: number }>;
}

export interface CacheEntry {
  id: string;
  hash: string;
  model: string;
  prompt: string;
  response: string;
  usage: TokenUsage;
  embedding?: Float32Array;
  createdAt: Date;
  expiresAt: Date;
  hits: number;
}

export interface CacheMatch {
  entry: CacheEntry;
  kind: CacheKind;
  similarity: number;
}
