import {
  DEFAULT_BASE_URLS,
  DEFAULT_EMBED_DIMENSIONS,
  DEFAULT_EMBED_MODELS,
  defaultBaseUrl,
  type OpenArcConfig,
} from "../application/config";
import { ConfigError } from "../domain/errors";
import type { HardwareProfile, ModelSpec } from "../domain/entities";
import type { ContextPlan } from "../domain/value-objects/SystemBudget";
import { planCloudContext, planContext } from "../domain/value-objects/SystemBudget";
import type { ChatModel, Embedder } from "../domain/ports/chat";
import { OllamaChatModel } from "../adapters/llm/ollama/OllamaChatModel";
import { OllamaEmbedder } from "../adapters/llm/ollama/OllamaEmbedder";
import { OpenAiChatModel, OpenAiEmbedder } from "../adapters/llm/openai/OpenAiChatModel";
import { AnthropicChatModel } from "../adapters/llm/anthropic/AnthropicChatModel";

export interface ModelCatalog {
  listModels(): Promise<Array<{ name: string; sizeBytes: number }>>;
}

export type ProviderModel = ChatModel & ModelCatalog;

const PREFERRED_MODELS = [
  "qwen3:8b",
  "qwen3:4b",
  "llama3.1:8b",
  "gemma3:4b",
  "qwen2.5-coder:7b",
  "qwen3:0.6b",
];

export const CLOUD_LABELS: Record<"openai" | "anthropic", string> = {
  openai: "OpenAI-compatible",
  anthropic: "Anthropic",
};

export function buildChatModel(config: OpenArcConfig): ProviderModel {
  const baseUrl = resolveBaseUrl(config);
  switch (config.model.provider) {
    case "openai":
      return new OpenAiChatModel({
        baseUrl,
        apiKey: config.model.apiKey,
        defaultContextLength: config.model.contextWindow || 128_000,
      });
    case "anthropic":
      return new AnthropicChatModel({
        baseUrl,
        apiKey: config.model.apiKey,
        defaultContextLength: config.model.contextWindow || 200_000,
      });
    case "ollama":
    default:
      return new OllamaChatModel(baseUrl);
  }
}

function resolveBaseUrl(config: OpenArcConfig): string {
  const configured = config.model.baseUrl.trim();
  // Configs written before cloud support pin the Ollama URL. When a cloud
  // provider is selected, treat that leftover value as unset.
  if (
    config.model.provider !== "ollama" &&
    (!configured || configured.replace(/\/+$/, "") === DEFAULT_BASE_URLS.ollama)
  ) {
    return defaultBaseUrl(config.model.provider);
  }
  return configured || defaultBaseUrl(config.model.provider);
}

/**
 * Cloud calls cost money, so a cloud provider must be explicit: a key and a
 * model name are required. The free local path never hits this check.
 */
export function assertCloudReady(config: OpenArcConfig, requestedName: string): void {
  if (config.model.provider === "ollama") return;
  const label = CLOUD_LABELS[config.model.provider];

  if (!requestedName.trim()) {
    throw new ConfigError(
      `${label} needs a model name.`,
      config.model.provider === "openai"
        ? 'Set [model].name = "gpt-4.1-mini" (or another model from /v1/models).'
        : 'Set [model].name = "claude-sonnet-4-5" (or another model from the Models API).',
    );
  }
  if (!config.model.apiKey) {
    throw new ConfigError(
      `${label} needs an API key.`,
      "Set [model].api_key, OPENARC_API_KEY, or the provider-specific environment variable.",
    );
  }
  if (!config.model.baseUrl) {
    throw new ConfigError(`${label} needs a base URL.`, "Set [model].base_url.");
  }
}

export function chooseModelName(
  config: OpenArcConfig,
  requested: string,
  installed: Array<{ name: string; sizeBytes: number }>,
): string {
  if (config.model.provider !== "ollama") {
    assertCloudReady(config, requested);
    return requested.trim();
  }
  return chooseOllamaModel(requested, installed);
}

export function chooseOllamaModel(
  requested: string,
  installed: Array<{ name: string; sizeBytes: number }>,
): string {
  if (installed.length === 0) {
    throw new ConfigError(
      "No Ollama models are installed.",
      "Run `ollama pull qwen3:8b` (about 5 GB), then try again.",
    );
  }

  if (requested) {
    const found =
      installed.find((model) => model.name === requested) ??
      installed.find((model) => model.name === `${requested}:latest`) ??
      installed.find((model) => model.name.startsWith(`${requested}:`));
    if (found) return found.name;
    throw new ConfigError(
      `Model "${requested}" is not installed.`,
      `Installed: ${installed.map((model) => model.name).join(", ")}. Run \`ollama pull ${requested}\`.`,
    );
  }

  for (const name of PREFERRED_MODELS) {
    const found =
      installed.find((model) => model.name === name) ??
      installed.find((model) => model.name.startsWith(`${name.split(":")[0]}:`));
    if (found) return found.name;
  }

  const first = installed[0];
  if (!first) throw new ConfigError("No Ollama models are installed.");
  return first.name;
}

export function planFor(
  config: OpenArcConfig,
  hardware: HardwareProfile,
  spec: ModelSpec,
): ContextPlan {
  return config.model.provider === "ollama"
    ? planContext(hardware, spec, config.model.contextWindow)
    : planCloudContext(spec, config.model.contextWindow);
}

export function buildEmbedder(config: OpenArcConfig): Embedder {
  if (config.embed.provider === "openai") {
    return new OpenAiEmbedder({
      baseUrl: config.embed.baseUrl || defaultBaseUrl("openai"),
      apiKey: config.embed.apiKey,
      model: config.embed.model || DEFAULT_EMBED_MODELS.openai,
      dimensions: config.embed.dimensions || DEFAULT_EMBED_DIMENSIONS.openai,
    });
  }

  // Local embeddings stay local even when chat runs in the cloud, unless a
  // custom embed base URL was configured.
  const baseUrl =
    config.embed.baseUrl ||
    (config.model.provider === "ollama" ? config.model.baseUrl : DEFAULT_BASE_URLS.ollama);
  return new OllamaEmbedder(
    baseUrl,
    config.embed.model || DEFAULT_EMBED_MODELS.ollama,
    config.embed.dimensions || DEFAULT_EMBED_DIMENSIONS.ollama,
  );
}
