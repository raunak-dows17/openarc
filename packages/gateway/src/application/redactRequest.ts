import type { ChatMessage, ChatRequest } from "../domain/types";
import type { RedactionResult, Redactor } from "../domain/redaction";

export interface RedactedRequest {
  request: ChatRequest;
  map: Map<string, string>;
  count: number;
  kinds: Record<string, number>;
}

function redactMessage(message: ChatMessage, redactor: Redactor): {
  message: ChatMessage;
  result?: RedactionResult;
} {
  const content = message.content;
  if (typeof content === "string") {
    const result = redactor.redact(content);
    if (result.count === 0) return { message };
    return { message: { ...message, content: result.text }, result };
  }

  if (!Array.isArray(content)) return { message };

  let count = 0;
  const kinds: Record<string, number> = {};
  const map = new Map<string, string>();
  const parts = content.map((part) => {
    if (!part || typeof part !== "object" || !("text" in part)) return part;
    const text = (part as { text?: unknown }).text;
    if (typeof text !== "string") return part;
    const result = redactor.redact(text);
    if (result.count === 0) return part;
    count += result.count;
    for (const [key, value] of Object.entries(result.kinds)) kinds[key] = (kinds[key] ?? 0) + value;
    for (const [placeholder, value] of result.map) map.set(placeholder, value);
    return { ...(part as Record<string, unknown>), text: result.text };
  });

  if (count === 0) return { message };
  return {
    message: { ...message, content: parts },
    result: { text: "", map, count, kinds },
  };
}

/**
 * Redacts every message in a request and merges the placeholder maps, so a
 * value mentioned twice keeps one placeholder across the whole conversation.
 */
export function redactRequest(request: ChatRequest, redactor: Redactor): RedactedRequest {
  const map = new Map<string, string>();
  const kinds: Record<string, number> = {};
  let count = 0;

  const messages = request.messages.map((message) => {
    const { message: redacted, result } = redactMessage(message, redactor);
    if (!result) return redacted;
    count += result.count;
    for (const [key, value] of Object.entries(result.kinds)) {
      kinds[key] = (kinds[key] ?? 0) + value;
    }
    for (const [placeholder, value] of result.map) map.set(placeholder, value);
    return redacted;
  });

  return { request: { ...request, messages }, map, count, kinds };
}
