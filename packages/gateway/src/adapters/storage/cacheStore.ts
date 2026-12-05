import type { CacheStore } from "../../domain/ports";
import type { CacheEntry, CacheMatch } from "../../domain/types";
import type { GatewayDatabase } from "./database";
import { cosine, decodeVector, encodeVector } from "./vector";

interface CacheRow {
  id: string;
  hash: string;
  model: string;
  prompt: string;
  response: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  embedding: Uint8Array | null;
  dims: number | null;
  created_at: string;
  expires_at: string;
  hits: number;
}

function toEntry(row: CacheRow): CacheEntry {
  const embedding = decodeVector(row.embedding);
  return {
    id: row.id,
    hash: row.hash,
    model: row.model,
    prompt: row.prompt,
    response: row.response,
    usage: {
      promptTokens: row.prompt_tokens,
      completionTokens: row.completion_tokens,
      totalTokens: row.total_tokens,
    },
    ...(embedding ? { embedding } : {}),
    createdAt: new Date(row.created_at),
    expiresAt: new Date(row.expires_at),
    hits: row.hits,
  };
}

/** How many live rows a similarity search may scan. Older entries fall off. */
const SCAN_LIMIT = 500;

export class SqliteCacheStore implements CacheStore {
  constructor(private readonly db: GatewayDatabase) {}

  async findExact(hash: string, model: string, now: Date): Promise<CacheEntry | undefined> {
    const row = this.db.raw
      .prepare(
        `SELECT * FROM cache_entries
          WHERE hash = ? AND model = ? AND expires_at > ?
          ORDER BY created_at DESC LIMIT 1`,
      )
      .get(hash, model, now.toISOString()) as CacheRow | undefined;
    return row ? toEntry(row) : undefined;
  }

  async findSimilar(
    vector: Float32Array,
    model: string,
    threshold: number,
    now: Date,
    limit = 3,
  ): Promise<CacheMatch[]> {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM cache_entries
          WHERE model = ? AND expires_at > ? AND embedding IS NOT NULL
          ORDER BY created_at DESC LIMIT ${SCAN_LIMIT}`,
      )
      .all(model, now.toISOString()) as unknown as CacheRow[];

    const matches: CacheMatch[] = [];
    for (const row of rows) {
      const embedding = decodeVector(row.embedding);
      if (!embedding) continue;
      const similarity = cosine(vector, embedding);
      if (similarity < threshold) continue;
      matches.push({ entry: toEntry(row), kind: "semantic", similarity });
    }
    return matches.sort((left, right) => right.similarity - left.similarity).slice(0, limit);
  }

  async save(entry: CacheEntry): Promise<void> {
    this.db.raw
      .prepare(
        `INSERT INTO cache_entries
          (id, hash, model, prompt, response, prompt_tokens, completion_tokens, total_tokens,
           embedding, dims, created_at, expires_at, hits)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
         ON CONFLICT(id) DO UPDATE SET
           response = excluded.response,
           prompt_tokens = excluded.prompt_tokens,
           completion_tokens = excluded.completion_tokens,
           total_tokens = excluded.total_tokens,
           embedding = excluded.embedding,
           dims = excluded.dims,
           expires_at = excluded.expires_at`,
      )
      .run(
        entry.id,
        entry.hash,
        entry.model,
        entry.prompt,
        entry.response,
        entry.usage.promptTokens,
        entry.usage.completionTokens,
        entry.usage.totalTokens,
        entry.embedding ? encodeVector(entry.embedding) : null,
        entry.embedding ? entry.embedding.length : null,
        entry.createdAt.toISOString(),
        entry.expiresAt.toISOString(),
      );
  }

  async touch(id: string): Promise<void> {
    this.db.raw.prepare("UPDATE cache_entries SET hits = hits + 1 WHERE id = ?").run(id);
  }

  async clear(): Promise<number> {
    const before = this.db.raw.prepare("SELECT COUNT(*) AS count FROM cache_entries").get() as {
      count: number;
    };
    this.db.raw.prepare("DELETE FROM cache_entries").run();
    return before.count;
  }

  async stats(now: Date): Promise<{ entries: number; expired: number; hits: number }> {
    const live = this.db.raw
      .prepare("SELECT COUNT(*) AS count, COALESCE(SUM(hits), 0) AS hits FROM cache_entries WHERE expires_at > ?")
      .get(now.toISOString()) as { count: number; hits: number };
    const expired = this.db.raw
      .prepare("SELECT COUNT(*) AS count FROM cache_entries WHERE expires_at <= ?")
      .get(now.toISOString()) as { count: number };
    return { entries: live.count, hits: live.hits, expired: expired.count };
  }

  /** Drops expired rows. Called on startup and by `openarc cache prune`. */
  async prune(now: Date): Promise<number> {
    const result = this.db.raw
      .prepare("DELETE FROM cache_entries WHERE expires_at <= ?")
      .run(now.toISOString());
    return Number(result.changes ?? 0);
  }
}
