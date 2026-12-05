import { randomUUID } from "node:crypto";
import type { ModelSpec, ToolCall, ToolSchema } from "../../../domain/entities";
import { ProviderError } from "../../../domain/errors";
import type { ChatChunk, ChatModel, ChatRequest } from "../../../domain/ports/chat";

interface OllamaTag {
  name: string;
  model?: string;
  size?: number;
  details?: {
    family?: string;
    parameter_size?: string;
    quantization_level?: string;
  };
}

interface OllamaShow {
  model_info?: Record<string, unknown>;
  details?: {
    family?: string;
    parameter_size?: string;
    quantization_level?: string;
  };
}

function num(info: Record<string, unknown>, key: string): number | undefined {
  const value = info[key];
  return typeof value === "number" ? value : undefined;
}

function pickModel(tags: OllamaTag[], requested: string): OllamaTag | undefined {
  return (
    tags.find((tag) => tag.name === requested) ??
    tags.find((tag) => tag.name === `${requested}:latest`) ??
    tags.find((tag) => tag.name.startsWith(`${requested}:`)) ??
    tags.find((tag) => tag.name.split(":")[0] === requested)
  );
}

export class OllamaChatModel implements ChatModel {
  readonly id = "ollama";

  constructor(private readonly baseUrl: string) {}

  async listModels(): Promise<Array<{ name: string; sizeBytes: number; family?: string; parameters?: string }>> {
    const data = await this.getJson<{ models?: OllamaTag[] }>("/api/tags");
    return (data.models ?? []).map((model) => ({
      name: model.name,
      sizeBytes: model.size ?? 0,
      ...(model.details?.family ? { family: model.details.family } : {}),
      ...(model.details?.parameter_size ? { parameters: model.details.parameter_size } : {}),
    }));
  }

  async describe(model: string): Promise<ModelSpec> {
    const tags = await this.getJson<{ models?: OllamaTag[] }>("/api/tags");
    const found = pickModel(tags.models ?? [], model);
    const name = found?.name ?? model;
    const show = await this.postJson<OllamaShow>("/api/show", { model: name });
    const info = show.model_info ?? {};
    const arch = Object.keys(info)
      .find((key) => key.endsWith(".context_length"))
      ?.replace(/\.context_length$/, "");

    const at = (suffix: string): number | undefined =>
      arch ? num(info, `${arch}.${suffix}`) : undefined;

    const embeddingLength = at("embedding_length");
    const headCount = at("attention.head_count");
    const keyLength = at("attention.key_length");

    return {
      name,
      sizeBytes: found?.size ?? 0,
      contextLength: at("context_length") ?? 4096,
      ...(arch ? { family: show.details?.family ?? arch } : {}),
      ...(show.details?.parameter_size ? { parameterSize: show.details.parameter_size } : {}),
      ...(show.details?.quantization_level ? { quantization: show.details.quantization_level } : {}),
      ...(at("block_count") !== undefined ? { layers: at("block_count") } : {}),
      ...(at("attention.head_count_kv") !== undefined ? { kvHeads: at("attention.head_count_kv") } : {}),
      ...(keyLength !== undefined
        ? { headDim: keyLength }
        : embeddingLength && headCount
          ? { headDim: Math.round(embeddingLength / headCount) }
          : {}),
      ...(embeddingLength !== undefined ? { embeddingLength } : {}),
    };
  }

  async *chat(request: ChatRequest): AsyncIterable<ChatChunk> {
    const tools = request.tools.map((tool: ToolSchema) => ({
      type: "function" as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: request.signal ?? null,
        body: JSON.stringify({
          model: request.model,
          messages: request.messages.map((message) => ({
            role: message.role,
            content: message.content,
            ...(message.toolCalls?.length
              ? {
                  tool_calls: message.toolCalls.map((call) => ({
                    function: { name: call.name, arguments: call.args },
                  })),
                }
              : {}),
            ...(message.toolName ? { tool_name: message.toolName } : {}),
          })),
          ...(tools.length > 0 ? { tools } : {}),
          ...(request.format ? { format: request.format } : {}),
          stream: true,
          options: {
            temperature: request.temperature,
            num_ctx: request.numCtx,
          },
          keep_alive: request.keepAlive ?? "5m",
        }),
      });
    } catch (error) {
      if (request.signal?.aborted) return;
      throw new ProviderError(
        `Could not reach Ollama at ${this.baseUrl}.`,
        "Start it with `ollama serve`, then run `openarc doctor`.",
        { cause: error },
      );
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new ProviderError(
        `Ollama returned ${response.status}: ${body.slice(0, 400)}`,
        "Check that the model is installed: `ollama list`.",
      );
    }
    if (!response.body) throw new ProviderError("Ollama returned an empty stream.");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let callIndex = 0;

    const handleLine = (line: string): ChatChunk[] => {
      const trimmed = line.trim();
      if (!trimmed) return [];
      let parsed: {
        error?: string;
        message?: { content?: string; tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }> };
        done?: boolean;
        prompt_eval_count?: number;
        eval_count?: number;
      };
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return [];
      }
      if (parsed.error) throw new ProviderError(`Ollama error: ${parsed.error}`);

      const chunks: ChatChunk[] = [];
      const content = parsed.message?.content;
      if (content) chunks.push({ type: "text", text: content });

      const rawCalls = parsed.message?.tool_calls;
      if (rawCalls && rawCalls.length > 0) {
        const calls: ToolCall[] = rawCalls.map((raw) => {
          callIndex += 1;
          let args: Record<string, unknown> = {};
          const rawArgs = raw.function?.arguments;
          if (typeof rawArgs === "string") {
            try {
              args = JSON.parse(rawArgs) as Record<string, unknown>;
            } catch {
              args = { _raw: rawArgs };
            }
          } else if (rawArgs && typeof rawArgs === "object") {
            args = rawArgs as Record<string, unknown>;
          }
          return {
            id: `call_${callIndex}_${randomUUID().slice(0, 6)}`,
            name: raw.function?.name ?? "unknown",
            args,
          };
        });
        chunks.push({ type: "tool_calls", calls });
      }

      if (parsed.done) {
        chunks.push({
          type: "usage",
          usage: {
            promptTokens: parsed.prompt_eval_count,
            completionTokens: parsed.eval_count,
          },
        });
      }
      return chunks;
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          for (const chunk of handleLine(line)) yield chunk;
          newline = buffer.indexOf("\n");
        }
      }
      if (buffer.trim()) {
        for (const chunk of handleLine(buffer)) yield chunk;
      }
    } finally {
      reader.releaseLock();
    }
  }

  private async getJson<T>(path: string): Promise<T> {
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new ProviderError(`Ollama ${path} returned ${response.status}`);
      return (await response.json()) as T;
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(
        `Could not reach Ollama at ${this.baseUrl}.`,
        "Start it with `ollama serve`.",
        { cause: error },
      );
    }
  }

  private async postJson<T>(path: string, body: unknown): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new ProviderError(`Ollama ${path} returned ${response.status}: ${text.slice(0, 300)}`);
    }
    return (await response.json()) as T;
  }
}
