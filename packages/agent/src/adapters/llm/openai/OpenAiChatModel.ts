import type { ModelMessage, ModelSpec, ToolCall } from "../../../domain/entities";
import { ProviderError } from "../../../domain/errors";
import type { ChatChunk, ChatModel, ChatRequest } from "../../../domain/ports/chat";
import { readSse, type FetchLike } from "../sse";

interface OpenAiChatModelOptions {
  baseUrl: string;
  apiKey: string;
  /** Used by `describe` because the models endpoint does not expose it. */
  defaultContextLength?: number;
  fetch?: FetchLike;
}

interface OpenAiDeltaToolCall {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface OpenAiStreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      tool_calls?: OpenAiDeltaToolCall[];
    };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string; type?: string };
}

interface OpenAiModels {
  data?: Array<{ id?: string }>;
}

interface OpenAiEmbeddings {
  data?: Array<{ embedding?: number[]; index?: number }>;
}

/** OpenAI wire format, shared by OpenAI and every compatible provider. */
export function toOpenAiMessages(messages: ModelMessage[]): Array<Record<string, unknown>> {
  let pendingToolIds: string[] = [];
  return messages.map((message) => {
    if (message.role === "assistant" && message.toolCalls?.length) {
      pendingToolIds = message.toolCalls.map((call) => call.id);
      return {
        role: "assistant",
        content: message.content || null,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.args) },
        })),
      };
    }
    if (message.role === "tool") {
      const toolCallId = message.toolCallId ?? pendingToolIds.shift() ?? "";
      if (message.toolCallId) {
        const at = pendingToolIds.indexOf(message.toolCallId);
        if (at >= 0) pendingToolIds.splice(at, 1);
      }
      return { role: "tool", tool_call_id: toolCallId, content: message.content };
    }
    if (message.role !== "assistant") pendingToolIds = [];
    return { role: message.role, content: message.content };
  });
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

export class OpenAiChatModel implements ChatModel {
  readonly id = "openai";
  private readonly baseUrl: string;
  private readonly defaultContextLength: number;
  private readonly fetchImpl: FetchLike;

  constructor(private readonly options: OpenAiChatModelOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.defaultContextLength = options.defaultContextLength ?? 128_000;
    this.fetchImpl = options.fetch ?? fetch;
  }

  async listModels(): Promise<Array<{ name: string; sizeBytes: number }>> {
    const data = await this.request<OpenAiModels>("/models");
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
      family: "cloud",
    };
  }

  async *chat(request: ChatRequest): AsyncIterable<ChatChunk> {
    const tools = request.tools.map((tool) => ({
      type: "function" as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: this.headers(),
        signal: request.signal ?? null,
        body: JSON.stringify({
          model: request.model,
          messages: toOpenAiMessages(request.messages),
          stream: true,
          stream_options: { include_usage: true },
          temperature: request.temperature,
          ...(tools.length > 0 ? { tools, tool_choice: "auto" } : {}),
        }),
      });
    } catch (error) {
      if (request.signal?.aborted) return;
      throw new ProviderError(
        `Could not reach the OpenAI-compatible provider at ${this.baseUrl}.`,
        "Check [model].base_url, the network, and [model].api_key.",
        { cause: error },
      );
    }

    if (!response.ok) throw await this.httpError(response);
    if (!response.body) throw new ProviderError("Provider returned an empty stream.");

    const partial = new Map<number, { id?: string; name: string; args: string }>();
    let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;

    try {
      for await (const event of readSse(response.body, request.signal)) {
        if (event.data === "[DONE]") break;
        let parsed: OpenAiStreamChunk;
        try {
          parsed = JSON.parse(event.data) as OpenAiStreamChunk;
        } catch {
          continue;
        }
        if (parsed.error) {
          throw new ProviderError(`Provider error: ${parsed.error.message ?? "unknown"}`);
        }

        const choice = parsed.choices?.[0];
        const content = choice?.delta?.content;
        if (content) yield { type: "text", text: content };

        for (const call of choice?.delta?.tool_calls ?? []) {
          const index = call.index ?? 0;
          const entry = partial.get(index) ?? { name: "", args: "" };
          if (call.id) entry.id = call.id;
          if (call.function?.name) entry.name += call.function.name;
          if (call.function?.arguments) entry.args += call.function.arguments;
          partial.set(index, entry);
        }

        if (parsed.usage) usage = parsed.usage;
      }
    } catch (error) {
      if (request.signal?.aborted) return;
      throw error;
    }

    const calls: ToolCall[] = [...partial.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, entry]) => ({
        id: entry.id ?? `call_${index}`,
        name: entry.name || "unknown",
        args: parseArgs(entry.args),
      }));
    if (calls.length > 0) yield { type: "tool_calls", calls };

    if (usage) {
      yield {
        type: "usage",
        usage: {
          promptTokens: usage.prompt_tokens,
          completionTokens: usage.completion_tokens,
        },
      };
    }
  }

  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      ...(this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {}),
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
        `Could not reach the OpenAI-compatible provider at ${this.baseUrl}.`,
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
        `The OpenAI-compatible provider rejected the API key (${response.status}).`,
        "Set [model].api_key, OPENARC_API_KEY, or OPENAI_API_KEY.",
      );
    }
    if (response.status === 404) {
      return new ProviderError(
        `Provider returned 404: ${body.slice(0, 200)}`,
        "Check [model].base_url and [model].name.",
      );
    }
    if (response.status === 429) {
      return new ProviderError(
        "The provider rate-limited this request (429).",
        "Wait, lower usage, or switch back to Ollama with [model].provider = \"ollama\".",
      );
    }
    return new ProviderError(`Provider returned ${response.status}: ${body.slice(0, 400)}`);
  }
}

interface OpenAiEmbedderOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  dimensions?: number;
  fetch?: FetchLike;
}

/** Optional cloud embeddings. Local Ollama embeddings stay the default. */
export class OpenAiEmbedder {
  readonly dimensions: number;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(private readonly options: OpenAiEmbedderOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.dimensions = options.dimensions ?? 1536;
    this.fetchImpl = options.fetch ?? fetch;
  }

  get model(): string {
    return this.options.model;
  }

  async available(): Promise<boolean> {
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/models`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/embeddings`, {
        method: "POST",
        headers: this.headers(),
        signal: AbortSignal.timeout(30_000),
        body: JSON.stringify({ model: this.options.model, input: texts }),
      });
    } catch (error) {
      throw new ProviderError(`Could not reach the embedding provider at ${this.baseUrl}.`, undefined, {
        cause: error,
      });
    }
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new ProviderError(
        `Embedding model "${this.options.model}" failed (${response.status}).`,
        "Check [embed].model and [embed].api_key.",
        { cause: new Error(body.slice(0, 200)) },
      );
    }
    const data = (await response.json()) as OpenAiEmbeddings;
    return [...(data.data ?? [])]
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map((entry) => Float32Array.from(entry.embedding ?? []));
  }

  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      ...(this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {}),
    };
  }
}
