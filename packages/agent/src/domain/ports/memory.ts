import type {
  KnowledgeEntry,
  Memory,
  MemoryKind,
} from "../entities";

export interface KnowledgeHit {
  entry: KnowledgeEntry;
  score: number;
  fresh: boolean;
}

export interface MemoryDelta {
  importance: number;
  confidence: number;
}

export interface MemoryStore {
  save(memory: Memory): Promise<void>;
  searchByText(query: string, limit: number): Promise<Memory[]>;
  searchByVector(vector: Float32Array, limit: number): Promise<Memory[]>;
  markUsed(ids: string[], at: Date): Promise<void>;
  /** Nudge salience after feedback. Values are clamped to [0.02, 1]. */
  adjust(ids: string[], delta: MemoryDelta): Promise<void>;
  list(limit: number): Promise<Memory[]>;
  delete(id: string): Promise<void>;
  stats(): Promise<{ count: number; byKind: Record<MemoryKind, number> }>;
}

export interface KnowledgeLedger {
  upsert(entry: KnowledgeEntry): Promise<void>;
  search(query: string, vector: Float32Array | null, limit: number): Promise<KnowledgeHit[]>;
  byUrl(url: string): Promise<KnowledgeEntry | undefined>;
  supersede(id: string, byId: string): Promise<void>;
  markUsed(ids: string[], at: Date): Promise<void>;
  /** Lower confidence when the user says an answer built on this source was wrong. */
  adjustConfidence(ids: string[], delta: number): Promise<void>;
  stale(now: Date, limit: number): Promise<KnowledgeEntry[]>;
  /** Recent non-superseded entries for the memory explorer. */
  list(limit: number): Promise<KnowledgeEntry[]>;
  stats(): Promise<{ count: number; fresh: number; stale: number }>;
}
