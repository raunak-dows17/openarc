import { randomUUID } from "node:crypto";
import type { Message, Role, ToolCall } from "../../../domain/entities";
import type { SessionStore, TraceStore } from "../../../domain/ports/platform";
import type { Database } from "./Database";
import { mkdir, appendFile } from "node:fs/promises";
import { join } from "node:path";

interface MessageRow {
  id: string;
  role: string;
  content: string;
  tool_calls: string | null;
  tool_name: string | null;
  created_at: string;
}

export class SqliteSessionStore implements SessionStore {
  constructor(private readonly db: Database) {}

  newSessionId(): string {
    return randomUUID();
  }

  async appendMessage(sessionId: string, message: Message): Promise<void> {
    const now = new Date().toISOString();
    this.db.raw
      .prepare(
        `INSERT INTO sessions(id, title, created_at, updated_at) VALUES(?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at`,
      )
      .run(sessionId, null, now, now);
    this.db.raw
      .prepare(
        `INSERT OR REPLACE INTO messages(id, session_id, role, content, tool_calls, tool_name, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        message.id,
        sessionId,
        message.role,
        message.content,
        message.toolCalls ? JSON.stringify(message.toolCalls) : null,
        message.toolName ?? null,
        message.createdAt.toISOString(),
      );
  }

  async recentMessages(sessionId: string, limit: number): Promise<Message[]> {
    const rows = this.db.raw
      .prepare(
        `SELECT id, role, content, tool_calls, tool_name, created_at
         FROM messages WHERE session_id = ? ORDER BY rowid DESC LIMIT ?`,
      )
      .all(sessionId, limit) as unknown as MessageRow[];

    return rows.reverse().map((row) => this.toMessage(row));
  }

  private toMessage(row: MessageRow): Message {
    let toolCalls: ToolCall[] | undefined;
    if (row.tool_calls) {
      try {
        toolCalls = JSON.parse(row.tool_calls) as ToolCall[];
      } catch {
        toolCalls = undefined;
      }
    }
    return {
      id: row.id,
      role: row.role as Role,
      content: row.content,
      ...(toolCalls ? { toolCalls } : {}),
      ...(row.tool_name ? { toolName: row.tool_name } : {}),
      createdAt: new Date(row.created_at),
    };
  }
}

export class SqliteTraceStore implements TraceStore {
  constructor(
    private readonly db: Database,
    private readonly tracesDir: string,
  ) {}

  async append(sessionId: string, event: unknown): Promise<void> {
    const now = new Date().toISOString();
    const type =
      typeof event === "object" && event !== null && "type" in event
        ? String((event as { type: unknown }).type)
        : "unknown";
    this.db.raw
      .prepare("INSERT INTO events(session_id, type, payload, created_at) VALUES(?, ?, ?, ?)")
      .run(sessionId, type, JSON.stringify(event), now);

    try {
      await mkdir(this.tracesDir, { recursive: true });
      const file = join(this.tracesDir, `${sessionId.slice(0, 8)}.jsonl`);
      await appendFile(file, `${JSON.stringify({ at: now, sessionId, event })}\n`, "utf8");
    } catch {
      // traces are best-effort; never break a turn because of them
    }
  }
}
