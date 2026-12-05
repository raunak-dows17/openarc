import type { Memory, MemoryKind } from "../../../domain/entities";
import type { MemoryStore } from "../../../domain/ports/memory";
import type { Database } from "./Database";
import { cosine, decodeVector, encodeVector, ftsQuery, recencyScore } from "./vector";

interface MemoryRow {
  id: string;
  kind: string;
  content: string;
  importance: number;
  confidence: number;
  source_url: string | null;
  created_at: string;
  last_used_at: string | null;
  use_count: number;
  session_id: string | null;
  embedding: Uint8Array | null;
  dims: number | null;
  rank?: number;
}

const KINDS: MemoryKind[] = ["episode", "fact", "preference", "procedure", "insight", "error"];

function toMemory(row: MemoryRow): Memory {
  const embedding = decodeVector(row.embedding);
  return {
    id: row.id,
    kind: (KINDS.includes(row.kind as MemoryKind) ? row.kind : "fact") as MemoryKind,
    content: row.content,
    importance: row.importance,
    confidence: row.confidence,
    ...(row.source_url ? { sourceUrl: row.source_url } : {}),
    createdAt: new Date(row.created_at),
    ...(row.last_used_at ? { lastUsedAt: new Date(row.last_used_at) } : {}),
    useCount: row.use_count,
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    ...(embedding ? { embedding } : {}),
  };
}

export class SqliteMemoryStore implements MemoryStore {
  constructor(private readonly db: Database) {}

  async save(memory: Memory): Promise<void> {
    const embedding = memory.embedding ? encodeVector(memory.embedding) : null;
    this.db.raw
      .prepare(
        `INSERT OR REPLACE INTO memories
         (id, kind, content, importance, confidence, source_url, created_at, last_used_at, use_count, session_id, embedding, dims)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        memory.id,
        memory.kind,
        memory.content,
        memory.importance,
        memory.confidence,
        memory.sourceUrl ?? null,
        memory.createdAt.toISOString(),
        memory.lastUsedAt?.toISOString() ?? null,
        memory.useCount,
        memory.sessionId ?? null,
        embedding,
        memory.embedding?.length ?? null,
      );
  }

  async searchByText(query: string, limit: number): Promise<Memory[]> {
    const match = ftsQuery(query);
    if (!match) return [];
    const rows = this.db.raw
      .prepare(
        `SELECT m.*, bm25(memories_fts) AS rank
         FROM memories_fts f JOIN memories m ON m.rowid = f.rowid
         WHERE memories_fts MATCH ?
         ORDER BY rank LIMIT ?`,
      )
      .all(match, limit) as unknown as MemoryRow[];
    return rows.map(toMemory);
  }

  async searchByVector(vector: Float32Array, limit: number): Promise<Memory[]> {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM memories WHERE embedding IS NOT NULL
         ORDER BY created_at DESC LIMIT 5000`,
      )
      .all() as unknown as MemoryRow[];

    const now = new Date();
    return rows
      .map((row) => {
        const embedding = decodeVector(row.embedding);
        if (!embedding) return undefined;
        const similarity = cosine(vector, embedding);
        const score =
          0.78 * similarity +
          0.14 * row.importance +
          0.08 * recencyScore(new Date(row.created_at), now);
        return { row, score };
      })
      .filter((entry): entry is { row: MemoryRow; score: number } => Boolean(entry))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((entry) => toMemory(entry.row));
  }

  async markUsed(ids: string[], at: Date): Promise<void> {
    if (ids.length === 0) return;
    const statement = this.db.raw.prepare(
      "UPDATE memories SET use_count = use_count + 1, last_used_at = ? WHERE id = ?",
    );
    for (const id of new Set(ids)) statement.run(at.toISOString(), id);
  }

  async adjust(ids: string[], delta: { importance: number; confidence: number }): Promise<void> {
    if (ids.length === 0) return;
    const statement = this.db.raw.prepare(
      `UPDATE memories
       SET importance = MIN(1, MAX(0.02, importance + ?)),
           confidence = MIN(1, MAX(0.02, confidence + ?))
       WHERE id = ?`,
    );
    for (const id of new Set(ids)) statement.run(delta.importance, delta.confidence, id);
  }

  async list(limit: number): Promise<Memory[]> {
    const rows = this.db.raw
      .prepare("SELECT * FROM memories ORDER BY created_at DESC LIMIT ?")
      .all(limit) as unknown as MemoryRow[];
    return rows.map(toMemory);
  }

  async delete(id: string): Promise<void> {
    this.db.raw.prepare("DELETE FROM memories WHERE id = ?").run(id);
  }

  async stats(): Promise<{ count: number; byKind: Record<MemoryKind, number> }> {
    const rows = this.db.raw
      .prepare("SELECT kind, COUNT(*) AS count FROM memories GROUP BY kind")
      .all() as unknown as Array<{ kind: string; count: number }>;

    const byKind = Object.fromEntries(KINDS.map((kind) => [kind, 0])) as Record<MemoryKind, number>;
    let count = 0;
    for (const row of rows) {
      const kind = (KINDS.includes(row.kind as MemoryKind) ? row.kind : "fact") as MemoryKind;
      byKind[kind] += row.count;
      count += row.count;
    }
    return { count, byKind };
  }
}
