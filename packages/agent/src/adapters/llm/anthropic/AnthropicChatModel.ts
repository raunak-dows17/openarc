import type { ModelMessage, ModelSpec, ToolCall } from "../../../domain/entities";
import { ProviderError } from "../../../domain/errors";
import type { ChatChunk, ChatModel, ChatRequest } from "../../../domain/ports/chat";
import { readSse, type FetchLike } from "../sse";

interface AnthropicChatModelOptions {
  baseUrl: string;
  apiKey: string;
  apiVersion?: string;
  maxTokens?: number;
  /** Used by `describe` because the models endpoint does not expose it. */
  defaultContextLength?: number;
  fetch?: FetchLike;
}

interface AnthropicMessage {
  role: "user" | "assistant";
  content: AnthropicBlock[];
}

type AnthropicBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string };

interface AnthropicModels {
  data?: Array<{ id?: string; display_name?: string }>;
}

interface AnthropicStreamEvent {
  type?: string;
  index?: number;
  message?: { usage?: { input_tokens?: number } };
  content_block?: { type?: string; id?: string; name?: string };
  delta?: {
    type?: string;
    text?: string;
    partial_json?: string;
    stop_reason?: string | null;
  };
  usage?: { output_tokens?: number };
  error?: { type?: string; message?: string };
}

function parseArgs(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : { value: parsed };
  } catch {
    return { _raw: raw };
  }
}

/**
 * Converts the agent's flat message list into Anthropic's block format.
 * System prompts become the top-level `system` field, and consecutive tool
 * results are grouped into one user message as the API requires.
 */
export function toAnthropicMessages(messages: ModelMessage[]): {
  system?: string;
  messages: AnthropicMessage[];
} {
  const systemParts: string[] = [];
  const out: AnthropicMessage[] = [];
  let pendingToolIds: string[] = [];

  const push = (role: "user" | "assistant", blocks: AnthropicBlock[]): void => {
    if (blocks.length === 0) return;
    const last = out.at(-1);
    if (last?.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };

  for (const message of messages) {
    if (message.role === "system") {
      systemParts.push(message.content);
      continue;
    }

    if (message.role === "tool") {
      const toolUseId = message.toolCallId ?? pendingToolIds.shift() ?? "";
      if (message.toolCallId) {
        const at = pendingToolIds.indexOf(message.toolCallId);
        if (at >= 0) pendingToolIds.splice(at, 1);
      }
      push("user", [{ type: "tool_result", tool_use_id: toolUseId, content: message.content }]);
      continue;
    }

    const blocks: AnthropicBlock[] = [];
    if (message.content) blocks.push({ type: "text", text: message.content });

    if (message.role === "assistant" && message.toolCalls?.length) {
      pendingToolIds = message.toolCalls.map((call) => call.id);
      for (const call of message.toolCalls) {
        blocks.push({ type: "tool_use", id: call.id, name: call.name, input: call.args });
      }
    } else {
      pendingToolIds = [];
    }

    if (blocks.length === 0) blocks.push({ type: "text", text: "" });
    push(message.role === "assistant" ? "assistant" : "user", blocks);
  }

  return {
    ...(systemParts.length > 0 ? { system: systemParts.join("\n\n") } : {}),
    messages: out,
  };
}

export class AnthropicChatModel implements ChatModel {
  readonly id = "anthropic";
  private readonly baseUrl: string;
  private readonly apiVersion: string;
  private readonly maxTokens: number;
  private readonly defaultContextLength: number;
  private readonly fetchImpl: FetchLike;

  constructor(private readonly options: AnthropicChatModelOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiVersion = options.apiVersion ?? "2023-06-01";
    this.maxTokens = options.maxTokens ?? 4096;
    this.defaultContextLength = options.defaultContextLength ?? 200_000;
    this.fetchImpl = options.fetch ?? fetch;
  }

  async listModels(): Promise<Array<{ name: string; sizeBytes: number }>> {
    const data = await this.request<AnthropicModels>("/models?limit=1000");
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => Boolean(id))
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ name, sizeBytes: 0 }));
  }

  async describe(model: string): Promise<ModelSpec> {
    return {
      name: model,
      sizeBytes: 0,
      contextLength: this.defaultContextLength,
      family: "anthropic",
    };
  }

  async *chat(request: ChatRequest): AsyncIterable<ChatChunk> {
    const { system, messages } = toAnthropicMessages(request.messages);
    const tools = request.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
    }));

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/messages`, {
        method: "POST",
        headers: this.headers(),
        signal: request.signal ?? null,
        body: JSON.stringify({
          model: request.model,
          max_tokens: this.maxTokens,
          temperature: Math.max(0, Math.min(1, request.temperature)),
          stream: true,
          ...(system ? { system } : {}),
          messages,
          ...(tools.length > 0 ? { tools } : {}),
        }),
      });
    } catch (error) {
      if (request.signal?.aborted) return;
      throw new ProviderError(
        `Could not reach Anthropic at ${this.baseUrl}.`,
        "Check [model].base_url, the network, and [model].api_key.",
        { cause: error },
      );
    }

    if (!response.ok) throw await this.httpError(response);
    if (!response.body) throw new ProviderError("Anthropic returned an empty stream.");

    const toolBlocks = new Map<number, { id?: string; name?: string; json: string }>();
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;

    try {
      for await (const event of readSse(response.body, request.signal)) {
        let payload: AnthropicStreamEvent;
        try {
          payload = JSON.parse(event.data) as AnthropicStreamEvent;
        } catch {
          continue;
        }
        const type = payload.type ?? event.event;

        if (type === "error") {
          throw new ProviderError(
            `Anthropic error: ${payload.error?.message ?? "unknown"}`,
            payload.error?.type === "rate_limit_error"
              ? "Wait, lower usage, or switch back to Ollama."
              : undefined,
          );
        }
        if (type === "message_start") {
          promptTokens = payload.message?.usage?.input_tokens ?? promptTokens;
          continue;
        }
        if (type === "content_block_start") {
          const block = payload.content_block;
          if (payload.index !== undefined) {
            toolBlocks.set(payload.index, {
              ...(block?.id ? { id: block.id } : {}),
              ...(block?.name ? { name: block.name } : {}),
              json: "",
            });
          }
          continue;
        }
        if (type === "content_block_delta") {
          const delta = payload.delta;
          if (delta?.type === "text_delta" && delta.text) {
            yield { type: "text", text: delta.text };
          } else if (delta?.type === "input_json_delta" && payload.index !== undefined) {
            const block = toolBlocks.get(payload.index);
            if (block) block.json += delta.partial_json ?? "";
          }
          continue;
        }
        if (type === "message_delta") {
          completionTokens = payload.usage?.output_tokens ?? completionTokens;
        }
      }
    } catch (error) {
      if (request.signal?.aborted) return;
      throw error;
    }

    const calls: ToolCall[] = [...toolBlocks.entries()]
      .filter(([, block]) => block.name !== undefined)
      .sort(([a], [b]) => a - b)
      .map(([index, block]) => ({
        id: block.id ?? `toolu_${index}`,
        name: block.name ?? "unknown",
        args: parseArgs(block.json),
      }));
    if (calls.length > 0) yield { type: "tool_calls", calls };

    if (promptTokens !== undefined || completionTokens !== undefined) {
      yield {
        type: "usage",
        usage: { promptTokens, completionTokens },
      };
    }
  }

  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      "anthropic-version": this.apiVersion,
      ...(this.options.apiKey ? { "x-api-key": this.options.apiKey } : {}),
    };
  }

  private async request<T>(path: string): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new ProviderError(
        `Could not reach Anthropic at ${this.baseUrl}.`,
        "Check [model].base_url and the network.",
        { cause: error },
      );
    }
    if (!response.ok) throw await this.httpError(response);
    return (await response.json()) as T;
  }

  private async httpError(response: Response): Promise<ProviderError> {
    const body = await response.text().catch(() => "");
    if (response.status === 401 || response.status === 403) {
      return new ProviderError(
        `Anthropic rejected the API key (${response.status}).`,
        "Set [model].api_key, OPENARC_API_KEY, or ANTHROPIC_API_KEY.",
      );
    }
    if (response.status === 404) {
      return new ProviderError(
        `Anthropic returned 404: ${body.slice(0, 200)}`,
        "Check [model].name and [model].base_url.",
      );
    }
    if (response.status === 429) {
      return new ProviderError(
        "Anthropic rate-limited this request (429).",
        "Wait, lower usage, or switch back to Ollama with [model].provider = \"ollama\".",
      );
    }
    return new ProviderError(`Anthropic returned ${response.status}: ${body.slice(0, 400)}`);
  }
}
