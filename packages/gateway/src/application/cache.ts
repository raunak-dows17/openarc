import { cacheable, promptKey } from "../domain/prompt";
import type { CacheStore, Clock, Embedder } from "../domain/ports";
import type { CacheMatch, ChatRequest, TokenUsage } from "../domain/types";
import { isVolatile } from "../domain/volatile";

export interface SemanticCacheOptions {
  enabled: boolean;
  ttlSeconds: number;
  threshold: number;
  hash: (text: string) => string;
  /**
   * Called once per distinct reason a response was not stored. Without this a
   * cache that never fills is indistinguishable from a cache that works.
   */
  onSkip?: (reason: string) => void;
}

export interface CacheDecision {
  match?: CacheMatch;
  reason: string;
}

/**
 * Answers repeat questions from a local store instead of the model.
 *
 * Two lookup paths: an exact hash (free, always available) and a semantic
 * vector search (needs an embedding model, catches reworded questions).
 * Volatile prompts and tool-calling requests are never cached.
 */
export class SemanticCache {
  private embedderReady: boolean | undefined;
  private readonly reported = new Set<string>();

  constructor(
    private readonly deps: {
      store: CacheStore;
      embedder: Embedder;
      clock: Clock;
      options: SemanticCacheOptions;
    },
  ) {}

  /** Reports a skip reason at most once, so logs do not repeat per request. */
  private decline(reason: string): false {
    const { onSkip } = this.deps.options;
    if (onSkip && !this.reported.has(reason)) {
      this.reported.add(reason);
      onSkip(reason);
    }
    return false;
  }

  async lookup(request: ChatRequest): Promise<CacheDecision> {
    const { options } = this.deps;
    if (!options.enabled) return { reason: "cache disabled" };

    const eligibility = cacheable(request);
    if (!eligibility.ok) return { reason: eligibility.reason ?? "not cacheable" };

    const key = promptKey(request);
    if (isVolatile(key)) return { reason: "volatile prompt" };

    const now = this.deps.clock.now();
    const exact = await this.deps.store.findExact(options.hash(key), request.model, now);
    if (exact) return { match: { entry: exact, kind: "exact", similarity: 1 }, reason: "exact" };

    if (!(await this.embedderAvailable())) return { reason: "no embedding model" };

    const [vector] = await this.deps.embedder.embed([key]).catch(() => []);
    if (!vector) return { reason: "embedding failed" };

    const similar = await this.deps.store.findSimilar(
      vector,
      request.model,
      options.threshold,
      now,
    );
    const best = similar[0];
    if (!best) return { reason: "no similar entry" };
    return { match: best, reason: "semantic" };
  }

  async store(request: ChatRequest, response: string, usage: TokenUsage): Promise<boolean> {
    const { options } = this.deps;
    if (!options.enabled) return this.decline("cache disabled");

    const eligibility = cacheable(request);
    if (!eligibility.ok) return this.decline(eligibility.reason ?? "not cacheable");

    const key = promptKey(request);
    if (isVolatile(key)) return this.decline("volatile prompt");
    // A reasoning model can spend its whole budget thinking and return no
    // answer. Replaying that would be worse than a miss, so it is not stored.
    if (!response.trim()) return this.decline("empty answer");

    const now = this.deps.clock.now();
    let embedding: Float32Array | undefined;
    if (await this.embedderAvailable()) {
      const [vector] = await this.deps.embedder.embed([key]).catch(() => []);
      embedding = vector;
    }

    await this.deps.store.save({
      id: options.hash(`${request.model}:${key}:${now.getTime()}`),
      hash: options.hash(key),
      model: request.model,
      prompt: key,
      response,
      usage,
      ...(embedding ? { embedding } : {}),
      createdAt: now,
      expiresAt: new Date(now.getTime() + options.ttlSeconds * 1000),
      hits: 0,
    });
    return true;
  }

  async touch(id: string): Promise<void> {
    await this.deps.store.touch(id).catch(() => undefined);
  }

  private async embedderAvailable(): Promise<boolean> {
    if (this.embedderReady === undefined) {
      this.embedderReady = await this.deps.embedder.available().catch(() => false);
    }
    return this.embedderReady;
  }
}
