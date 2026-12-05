import type { FeedbackRating, ModelStat, TurnRecord } from "../../../domain/entities";
import type { LearningStore } from "../../../domain/ports/platform";
import type { Database } from "./Database";

interface TurnRow {
  id: string;
  session_id: string;
  model: string;
  user_text: string;
  assistant_text: string;
  memory_ids: string;
  knowledge_ids: string;
  rating: string | null;
  note: string | null;
  created_at: string;
  rated_at: string | null;
}

interface ModelRow {
  model: string;
  tasks: number;
  wins: number;
  tool_pass_rate: number;
  updated_at: string;
}

function parseIds(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function toTurn(row: TurnRow): TurnRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    model: row.model,
    userText: row.user_text,
    assistantText: row.assistant_text,
    memoryIds: parseIds(row.memory_ids),
    knowledgeIds: parseIds(row.knowledge_ids),
    ...(row.rating === "good" || row.rating === "bad" ? { rating: row.rating } : {}),
    ...(row.note ? { note: row.note } : {}),
    createdAt: new Date(row.created_at),
    ...(row.rated_at ? { ratedAt: new Date(row.rated_at) } : {}),
  };
}

export class SqliteLearningStore implements LearningStore {
  constructor(private readonly db: Database) {}

  async recordTurn(turn: TurnRecord): Promise<void> {
    this.db.raw
      .prepare(
        `INSERT OR REPLACE INTO turns
         (id, session_id, model, user_text, assistant_text, memory_ids, knowledge_ids,
          rating, note, created_at, rated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        turn.id,
        turn.sessionId,
        turn.model,
        turn.userText,
        turn.assistantText,
        JSON.stringify(turn.memoryIds),
        JSON.stringify(turn.knowledgeIds),
        turn.rating ?? null,
        turn.note ?? null,
        turn.createdAt.toISOString(),
        turn.ratedAt?.toISOString() ?? null,
      );
  }

  async byId(turnId: string): Promise<TurnRecord | undefined> {
    const row = this.db.raw.prepare("SELECT * FROM turns WHERE id = ?").get(turnId) as
      | TurnRow
      | undefined;
    return row ? toTurn(row) : undefined;
  }

  async lastTurn(sessionId: string): Promise<TurnRecord | undefined> {
    const row = this.db.raw
      .prepare("SELECT * FROM turns WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get(sessionId) as TurnRow | undefined;
    return row ? toTurn(row) : undefined;
  }

  async rateTurn(
    turnId: string,
    rating: FeedbackRating,
    note: string | undefined,
    at: Date,
  ): Promise<boolean> {
    const result = this.db.raw
      .prepare(
        "UPDATE turns SET rating = ?, note = ?, rated_at = ? WHERE id = ? AND rating IS NULL",
      )
      .run(rating, note ?? null, at.toISOString(), turnId);
    return Number(result.changes) > 0;
  }

  async recordModelOutcome(model: string, outcome: { win: boolean }, at: Date): Promise<void> {
    this.db.raw
      .prepare(
        `INSERT INTO model_stats(model, tasks, wins, tool_pass_rate, updated_at)
         VALUES (?, 1, ?, 0, ?)
         ON CONFLICT(model) DO UPDATE SET
           tasks = tasks + 1,
           wins = wins + excluded.wins,
           updated_at = excluded.updated_at`,
      )
      .run(model, outcome.win ? 1 : 0, at.toISOString());
  }

  async modelStats(): Promise<ModelStat[]> {
    const rows = this.db.raw
      .prepare(
        "SELECT * FROM model_stats ORDER BY CAST(wins AS REAL) / MAX(tasks, 1) DESC, tasks DESC",
      )
      .all() as unknown as ModelRow[];
    return rows.map((row) => ({
      model: row.model,
      tasks: row.tasks,
      wins: row.wins,
      toolPassRate: row.tool_pass_rate,
      updatedAt: new Date(row.updated_at),
    }));
  }

  async feedbackStats(): Promise<{ good: number; bad: number; unrated: number }> {
    const rows = this.db.raw
      .prepare("SELECT COALESCE(rating, 'unrated') AS rating, COUNT(*) AS count FROM turns GROUP BY rating")
      .all() as unknown as Array<{ rating: string; count: number }>;

    const stats = { good: 0, bad: 0, unrated: 0 };
    for (const row of rows) {
      if (row.rating === "good") stats.good = row.count;
      else if (row.rating === "bad") stats.bad = row.count;
      else stats.unrated = row.count;
    }
    return stats;
  }
}
