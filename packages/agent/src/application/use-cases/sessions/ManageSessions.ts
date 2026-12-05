import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Message, SessionSummary } from "../../../domain/entities";
import { PolicyError } from "../../../domain/errors";
import type { SessionStore } from "../../../domain/ports/platform";

export interface SessionPreview {
  session: SessionSummary;
  messages: Message[];
}

export interface ManageSessionsDeps {
  sessions: SessionStore;
  /** Exports are written here, never anywhere else. */
  workspace: string;
}

function stamp(value: Date): string {
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(
    value.getHours(),
  )}:${pad(value.getMinutes())}`;
}

function safeName(value: string): string {
  return (
    value
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "session"
  );
}

function asMarkdown(session: SessionSummary, messages: Message[]): string {
  const lines: string[] = [
    `# ${session.title ?? `Session ${session.id.slice(0, 8)}`}`,
    "",
    `- session: ${session.id}`,
    `- created: ${stamp(session.createdAt)}`,
    `- updated: ${stamp(session.updatedAt)}`,
    `- messages: ${session.messageCount}`,
    "",
  ];

  for (const message of messages) {
    if (message.role === "user") {
      lines.push(`## You`, "", message.content, "");
    } else if (message.role === "assistant") {
      lines.push(`## Arc`, "", message.content, "");
    } else if (message.role === "tool") {
      lines.push(`> tool · ${message.toolName ?? "unknown"}`, "", message.content, "");
    }
  }
  return lines.join("\n");
}

/** Read-only browser operations plus workspace-local session export. */
export class ManageSessions {
  constructor(private readonly deps: ManageSessionsDeps) {}

  async list(limit = 50, filter = ""): Promise<SessionSummary[]> {
    const sessions = await this.deps.sessions.listSessions(limit);
    const query = filter.trim().toLowerCase();
    if (!query) return sessions;
    return sessions.filter(
      (session) =>
        session.id.toLowerCase().includes(query) ||
        (session.title ?? "").toLowerCase().includes(query),
    );
  }

  async messages(sessionId: string, limit = 500): Promise<Message[]> {
    return this.deps.sessions.listMessages(sessionId, limit);
  }

  async preview(sessionId: string, limit = 12): Promise<Message[]> {
    const messages = await this.deps.sessions.listMessages(sessionId, 5000);
    return messages.slice(-limit);
  }

  async rename(sessionId: string, title: string): Promise<void> {
    const clean = title.replace(/\s+/g, " ").trim();
    if (!clean) throw new PolicyError("A session title cannot be empty.");
    if (clean.length > 120) {
      throw new PolicyError("Session titles are limited to 120 characters.");
    }
    await this.deps.sessions.renameSession(sessionId, clean);
  }

  async remove(sessionId: string): Promise<void> {
    await this.deps.sessions.deleteSession(sessionId);
  }

  /** Returns the path inside the workspace where the export was written. */
  async export(sessionId: string): Promise<string> {
    const session = (await this.deps.sessions.listSessions(500)).find(
      (entry) => entry.id === sessionId,
    );
    if (!session) throw new PolicyError(`No session ${sessionId.slice(0, 8)}.`);
    const messages = await this.deps.sessions.listMessages(sessionId, 5000);
    const dir = join(this.deps.workspace, "exports");
    await mkdir(dir, { recursive: true });
    const name = `${safeName(session.title ?? session.id.slice(0, 8))}-${session.id.slice(0, 8)}.md`;
    const path = join(dir, name);
    await writeFile(path, asMarkdown(session, messages), "utf8");
    return path;
  }
}
