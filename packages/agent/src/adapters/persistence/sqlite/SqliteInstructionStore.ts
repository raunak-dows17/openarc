import type { InstructionScope, InstructionSet } from "../../../domain/entities";
import type { InstructionStore } from "../../../domain/ports/platform";
import type { Database } from "./Database";

interface InstructionRow {
  id: string;
  scope: string;
  name: string;
  content: string;
  priority: number;
  enabled: number;
  session_id: string | null;
  created_at: string;
  updated_at: string;
}

const SCOPES: InstructionScope[] = ["global", "agent", "session"];

function toInstruction(row: InstructionRow): InstructionSet {
  return {
    id: row.id,
    scope: SCOPES.includes(row.scope as InstructionScope)
      ? (row.scope as InstructionScope)
      : "global",
    name: row.name,
    content: row.content,
    priority: row.priority,
    enabled: row.enabled === 1,
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

const ORDER = "ORDER BY priority DESC, name COLLATE NOCASE";

export class SqliteInstructionStore implements InstructionStore {
  constructor(private readonly db: Database) {}

  async list(options?: { scope?: InstructionScope; sessionId?: string }): Promise<InstructionSet[]> {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options?.scope) {
      clauses.push("scope = ?");
      params.push(options.scope);
    }
    if (options?.scope === "session" && options.sessionId) {
      clauses.push("session_id = ?");
      params.push(options.sessionId);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db.raw
      .prepare(`SELECT * FROM instructions ${where} ${ORDER}`)
      .all(...params) as unknown as InstructionRow[];
    return rows.map(toInstruction);
  }

  async listForSession(sessionId: string): Promise<InstructionSet[]> {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM instructions
         WHERE scope != 'session' OR session_id = ?
         ${ORDER}`,
      )
      .all(sessionId) as unknown as InstructionRow[];
    return rows.map(toInstruction);
  }

  async save(instruction: InstructionSet): Promise<void> {
    const now = (instruction.updatedAt ?? new Date()).toISOString();
    const created = (instruction.createdAt ?? instruction.updatedAt ?? new Date()).toISOString();
    this.db.raw
      .prepare(
        `INSERT INTO instructions(id, scope, name, content, priority, enabled, session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           scope = excluded.scope,
           name = excluded.name,
           content = excluded.content,
           priority = excluded.priority,
           enabled = excluded.enabled,
           session_id = excluded.session_id,
           updated_at = excluded.updated_at`,
      )
      .run(
        instruction.id,
        instruction.scope,
        instruction.name,
        instruction.content,
        instruction.priority,
        instruction.enabled ? 1 : 0,
        instruction.sessionId ?? null,
        created,
        now,
      );
  }

  async setEnabled(id: string, enabled: boolean, at: Date): Promise<void> {
    this.db.raw
      .prepare("UPDATE instructions SET enabled = ?, updated_at = ? WHERE id = ?")
      .run(enabled ? 1 : 0, at.toISOString(), id);
  }

  async delete(id: string): Promise<void> {
    this.db.raw.prepare("DELETE FROM instructions WHERE id = ?").run(id);
  }
}
