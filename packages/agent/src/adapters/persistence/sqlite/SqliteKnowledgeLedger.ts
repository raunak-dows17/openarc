import type { KnowledgeEntry, KnowledgeKind } from "../../../domain/entities";
import type { KnowledgeHit, KnowledgeLedger } from "../../../domain/ports/memory";
import { isFresh } from "../../../domain/value-objects/Freshness";
import type { Database } from "./Database";
import { cosine, decodeVector, encodeVector, ftsQuery } from "./vector";

interface KnowledgeRow {
  id: string;
  claim: string;
  kind: string;
  source_url: string | null;
  source_title: string | null;
  fetched_at: string;
  verified_at: string;
  ttl_seconds: number;
  confidence: number;
  superseded_by: string | null;
  use_count: number;
  embedding: Uint8Array | null;
  rank?: number;
}

const KINDS: KnowledgeKind[] = ["volatile", "web_fact", "reference", "personal", "procedure"];

function toEntry(row: KnowledgeRow): KnowledgeEntry {
  const embedding = decodeVector(row.embedding);
  return {
    id: row.id,
    claim: row.claim,
    kind: (KINDS.includes(row.kind as KnowledgeKind) ? row.kind : "web_fact") as KnowledgeKind,
    ...(row.source_url ? { sourceUrl: row.source_url } : {}),
    ...(row.source_title ? { sourceTitle: row.source_title } : {}),
    fetchedAt: new Date(row.fetched_at),
    verifiedAt: new Date(row.verified_at),
    ttlSeconds: row.ttl_seconds,
    confidence: row.confidence,
    ...(row.superseded_by ? { supersededBy: row.superseded_by } : {}),
    useCount: row.use_count,
    ...(embedding ? { embedding } : {}),
  };
}

export class SqliteKnowledgeLedger implements KnowledgeLedger {
  constructor(private readonly db: Database) {}

  async upsert(entry: KnowledgeEntry): Promise<void> {
    const embedding = entry.embedding ? encodeVector(entry.embedding) : null;
    this.db.raw
      .prepare(
        `INSERT INTO knowledge
         (id, claim, kind, source_url, source_title, fetched_at, verified_at, ttl_seconds,
          confidence, superseded_by, use_count, last_used_at, embedding, dims)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           claim = excluded.claim,
           kind = excluded.kind,
           source_url = excluded.source_url,
           source_title = excluded.source_title,
           fetched_at = excluded.fetched_at,
           verified_at = excluded.verified_at,
           ttl_seconds = excluded.ttl_seconds,
           confidence = excluded.confidence,
           superseded_by = excluded.superseded_by,
           embedding = excluded.embedding,
           dims = excluded.dims`,
      )
      .run(
        entry.id,
        entry.claim,
        entry.kind,
        entry.sourceUrl ?? null,
        entry.sourceTitle ?? null,
        entry.fetchedAt.toISOString(),
        entry.verifiedAt.toISOString(),
        entry.ttlSeconds,
        entry.confidence,
        entry.supersededBy ?? null,
        entry.useCount,
        null,
        embedding,
        entry.embedding?.length ?? null,
      );
  }

  async search(query: string, vector: Float32Array | null, limit: number): Promise<KnowledgeHit[]> {
    const now = new Date();
    const scored = new Map<string, { row: KnowledgeRow; score: number }>();

    const match = ftsQuery(query);
    if (match) {
      const rows = this.db.raw
        .prepare(
          `SELECT k.*, bm25(knowledge_fts) AS rank
           FROM knowledge_fts f JOIN knowledge k ON k.rowid = f.rowid
           WHERE knowledge_fts MATCH ?
           ORDER BY rank LIMIT ?`,
        )
        .all(match, limit * 2) as unknown as KnowledgeRow[];
      for (const row of rows) {
        scored.set(row.id, { row, score: 0.74 });
      }
    }

    if (vector) {
      const rows = this.db.raw
        .prepare(
          `SELECT * FROM knowledge
           WHERE embedding IS NOT NULL AND superseded_by IS NULL
           ORDER BY verified_at DESC LIMIT 5000`,
        )
        .all() as unknown as KnowledgeRow[];

      for (const row of rows) {
        const embedding = decodeVector(row.embedding);
        if (!embedding) continue;
        const similarity = Math.max(0, cosine(vector, embedding));
        const existing = scored.get(row.id);
        if (existing) {
          existing.score = Math.max(existing.score, similarity);
        } else if (similarity > 0.2) {
          scored.set(row.id, { row, score: similarity });
        }
      }
    }

    return [...scored.values()]
      .filter((entry) => !entry.row.superseded_by)
      .map((entry) => {
        const knowledge = toEntry(entry.row);
        return {
          entry: knowledge,
          score: Number(entry.score.toFixed(3)),
          fresh: isFresh(knowledge, now),
        };
      })
      .sort((a, b) => Number(b.fresh) - Number(a.fresh) || b.score - a.score)
      .slice(0, limit);
  }

  async byUrl(url: string): Promise<KnowledgeEntry | undefined> {
    const row = this.db.raw
      .prepare(
        "SELECT * FROM knowledge WHERE source_url = ? AND superseded_by IS NULL ORDER BY verified_at DESC LIMIT 1",
      )
      .get(url) as unknown as KnowledgeRow | undefined;
    return row ? toEntry(row) : undefined;
  }

  async supersede(id: string, byId: string): Promise<void> {
    this.db.raw.prepare("UPDATE knowledge SET superseded_by = ? WHERE id = ?").run(byId, id);
  }

  async markUsed(ids: string[], at: Date): Promise<void> {
    if (ids.length === 0) return;
    const statement = this.db.raw.prepare(
      "UPDATE knowledge SET use_count = use_count + 1, last_used_at = ? WHERE id = ?",
    );
    for (const id of new Set(ids)) statement.run(at.toISOString(), id);
  }

  async adjustConfidence(ids: string[], delta: number): Promise<void> {
    if (ids.length === 0) return;
    const statement = this.db.raw.prepare(
      "UPDATE knowledge SET confidence = MIN(1, MAX(0.02, confidence + ?)) WHERE id = ?",
    );
    for (const id of new Set(ids)) statement.run(delta, id);
  }

  async list(limit: number): Promise<KnowledgeEntry[]> {
    const rows = this.db.raw
      .prepare(
        "SELECT * FROM knowledge WHERE superseded_by IS NULL ORDER BY verified_at DESC LIMIT ?",
      )
      .all(limit) as unknown as KnowledgeRow[];
    return rows.map(toEntry);
  }

  async stale(now: Date, limit: number): Promise<KnowledgeEntry[]> {    const rows = this.db.raw
      .prepare(
        "SELECT * FROM knowledge WHERE superseded_by IS NULL ORDER BY verified_at ASC LIMIT ?",
      )
      .all(Math.max(limit * 4, 100)) as unknown as KnowledgeRow[];
    return rows
      .map(toEntry)
      .filter((entry) => !isFresh(entry, now))
      .slice(0, limit);
  }

  async stats(): Promise<{ count: number; fresh: number; stale: number }> {
    const rows = this.db.raw
      .prepare("SELECT * FROM knowledge WHERE superseded_by IS NULL")
      .all() as unknown as KnowledgeRow[];
    const now = new Date();
    let fresh = 0;
    for (const row of rows) {
      if (isFresh(toEntry(row), now)) fresh += 1;
    }
    return { count: rows.length, fresh, stale: rows.length - fresh };
  }
}
