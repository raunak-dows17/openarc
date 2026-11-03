import { randomUUID } from "node:crypto";
import type {
  ApprovalDecision,
  ApprovalGateway,
  ApprovalRequest,
} from "../../domain/ports/platform";
import type { TelegramApi, TelegramCallbackQuery } from "../../domain/ports/telegram";
import { toMessage } from "../../domain/errors";

interface PendingApproval {
  chatId: string;
  toolName: string;
  text: string;
  resolve: (decision: ApprovalDecision) => void;
  timer: NodeJS.Timeout;
  messageId?: number;
}

export interface TelegramApprovalOptions {
  api: TelegramApi;
  /** Resolves the chat that owns a session; unknown sessions are denied. */
  chatForSession: (sessionId: string) => string | undefined;
  timeoutMs: number;
  log?: (line: string) => void;
  newId?: () => string;
}

function decisionLabel(decision: ApprovalDecision, timeout: boolean): string {
  if (timeout) return "Timed out — denied.";
  if (decision === "always") return "Always allowed for this chat.";
  if (decision === "approve") return "Approved.";
  return "Denied.";
}

function answerLabel(action: string): string {
  if (action === "always") return "Always allowed for this chat.";
  if (action === "approve") return "Approved.";
  return "Denied.";
}

/**
 * One gateway serves every Telegram chat. It routes by session ID and keeps
 * the pending resolver keyed by an opaque callback ID, so concurrent chats
 * cannot approve each other's tools.
 */
export class TelegramApprovalGateway implements ApprovalGateway {
  private readonly pending = new Map<string, PendingApproval>();
  private readonly always = new Map<string, Set<string>>();
  private readonly log: (line: string) => void;
  private disposed = false;

  constructor(private readonly options: TelegramApprovalOptions) {
    this.log = options.log ?? (() => {});
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  async request(request: ApprovalRequest): Promise<ApprovalDecision> {
    if (this.disposed) return "deny";
    if (!request.sessionId) return "deny";
    const chatId = this.options.chatForSession(request.sessionId);
    if (!chatId) {
      this.log(`telegram approval denied: no chat for session ${request.sessionId.slice(0, 8)}`);
      return "deny";
    }

    const allowed = this.always.get(chatId);
    if (allowed?.has(request.call.name)) return "approve";

    const id = (this.options.newId ?? (() => randomUUID().replace(/-/g, "")))();
    const args = JSON.stringify(request.call.args, null, 2) ?? "";
    const preview = args.length > 1200 ? `${args.slice(0, 1200)}…` : args;
    const text = [
      "Approval needed",
      "",
      `tool: ${request.call.name}`,
      request.manifest.title ? `what: ${request.manifest.title}` : "",
      `why: ${request.reason}`,
      "",
      preview,
    ]
      .filter((line) => line !== "")
      .join("\n");

    let messageId: number | undefined;
    try {
      const sent = await this.options.api.sendMessage(chatId, text, {
        inlineKeyboard: [
          [
            { text: "Approve", callbackData: `apr:${id}:approve` },
            { text: "Always allow", callbackData: `apr:${id}:always` },
            { text: "Deny", callbackData: `apr:${id}:deny` },
          ],
        ],
      });
      messageId = sent.messageId;
    } catch (error) {
      this.log(`telegram approval could not be sent: ${toMessage(error)}`);
      return "deny";
    }

    if (this.disposed) {
      if (messageId !== undefined) {
        void this.options.api
          .editMessageText(
            chatId,
            messageId,
            `Approval for ${request.call.name} — Denied (shutting down).`,
            { inlineKeyboard: [] },
          )
          .catch(() => {});
      }
      return "deny";
    }

    return new Promise<ApprovalDecision>((resolve) => {
      const timer = setTimeout(() => this.settle(id, "deny", true), this.options.timeoutMs);
      this.pending.set(id, {
        chatId,
        toolName: request.call.name,
        text: `Approval for ${request.call.name}`,
        resolve,
        timer,
        ...(messageId !== undefined ? { messageId } : {}),
      });
    });
  }

  /** Returns true when the callback belonged to this gateway. */
  async handleCallback(query: TelegramCallbackQuery): Promise<boolean> {
    const data = query.data ?? "";
    if (!data.startsWith("apr:")) return false;

    const [, id, action] = data.split(":");
    if (!id || !action) {
      await this.answer(query.id, "Unknown approval.");
      return true;
    }

    const pending = this.pending.get(id);
    if (!pending) {
      await this.answer(query.id, "This approval expired.");
      return true;
    }

    const chatId = query.message?.chat.id;
    if (chatId === undefined || String(chatId) !== pending.chatId) {
      await this.answer(query.id, "This approval belongs to another chat.");
      return true;
    }

    if (action !== "approve" && action !== "always" && action !== "deny") {
      await this.answer(query.id, "Unknown approval action.");
      return true;
    }

    this.settle(id, action, false);
    await this.answer(query.id, answerLabel(action));
    return true;
  }

  /** Denies everything still waiting, without touching the network. */
  dispose(): void {
    this.disposed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.resolve("deny");
    }
    this.pending.clear();
  }

  private settle(id: string, decision: ApprovalDecision, timeout: boolean): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);

    if (decision === "always") {
      const set = this.always.get(pending.chatId) ?? new Set<string>();
      set.add(pending.toolName);
      this.always.set(pending.chatId, set);
    }

    pending.resolve(decision);
    if (pending.messageId === undefined) return;
    void this.options.api
      .editMessageText(
        pending.chatId,
        pending.messageId,
        `${pending.text} — ${decisionLabel(decision, timeout)}`,
        { inlineKeyboard: [] },
      )
      .catch((error: unknown) => {
        this.log(`telegram approval message could not be edited: ${toMessage(error)}`);
      });
  }

  private async answer(callbackId: string, text: string): Promise<void> {
    try {
      await this.options.api.answerCallbackQuery(callbackId, text);
    } catch (error) {
      this.log(`telegram callback answer failed: ${toMessage(error)}`);
    }
  }
}
