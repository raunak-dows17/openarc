import type { ChatMessage, ChatRequest } from "./types";

/** Flattens message content to plain text, including OpenAI content-part arrays. */
export function messageText(message: ChatMessage): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && "text" in part) {
        const text = (part as { text?: unknown }).text;
        return typeof text === "string" ? text : "";
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

/**
 * The canonical text used for cache lookup. Roles are kept so that
 * "user: hi" and "system: hi" never collide, and whitespace is collapsed so
 * reformatting alone does not defeat the cache.
 */
export function promptKey(request: ChatRequest): string {
  return request.messages
    .map((message) => `${message.role}: ${messageText(message).replace(/\s+/g, " ").trim()}`)
    .join("\n");
}

/** Cacheable requests are plain chat: no tools, and a real model name. */
export function cacheable(request: ChatRequest): { ok: boolean; reason?: string } {
  if (!request.model?.trim()) return { ok: false, reason: "no model" };
  if (Array.isArray(request.tools) && request.tools.length > 0) {
    return { ok: false, reason: "tools present" };
  }
  if (request.messages.length === 0) return { ok: false, reason: "no messages" };
  const hasText = request.messages.some((message) => messageText(message).trim().length > 0);
  if (!hasText) return { ok: false, reason: "empty prompt" };
  return { ok: true };
}
