import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse } from "smol-toml";
import { z } from "zod";
import { ConfigError } from "../../domain/errors";
import {
  DEFAULT_EMBED_DIMENSIONS,
  DEFAULT_EMBED_MODELS,
  defaultBaseUrl,
  defaultConfig,
  type OpenArcConfig,
} from "../../application/config";

const DEFAULT_TOML = `# openarc configuration
# Everything here is local. No account, no telemetry.

[agent]
name = "Arc"
user_name = ""
persona = "a calm, precise local agent who prefers evidence over vibes."

[model]
# "ollama" runs locally and is free. "openai" works with any
# OpenAI-compatible API (OpenAI, OpenRouter, Groq, Together, llama.cpp).
# "anthropic" uses the native Messages API.
provider = "ollama"
# Leave empty for Ollama to auto-pick. Required for cloud providers.
name = ""
# Leave empty to use Ollama at http://127.0.0.1:11434, or the cloud
# provider default (https://api.openai.com/v1 / https://api.anthropic.com/v1).
base_url = ""
# Cloud only. Prefer OPENARC_API_KEY, OPENAI_API_KEY, or ANTHROPIC_API_KEY.
api_key = ""
temperature = 0.4
# 0 = size it automatically from RAM and the model's KV cache.
# Cloud providers treat 0 as a 32k self-imposed cap.
context_window = 0
max_steps = 6
keep_alive = "5m"

[embed]
# Keeping embeddings on Ollama is free even when chat runs in the cloud.
provider = "ollama"
enabled = true
# Empty / 0 = provider default: nomic-embed-text (768) or
# text-embedding-3-small (1536).
model = ""
base_url = ""
api_key = ""
dimensions = 0

[grounding]
# Reuse knowledge that is younger than its TTL; re-fetch older facts.
enabled = true
results = 5
max_pages = 2

[tools]
# "dangerous" asks before writes and shell commands.
approval = "dangerous"
network = true
shell_timeout_ms = 30000

[authoring]
# Let the daemon draft skills or declarative tools while idle. Drafts are
# written to skills/pending and tools/pending and never activate by themselves.
enabled = false
idle_minutes = 30
interval_hours = 24
max_pending = 8

[telegram]
# Create a bot with @BotFather and paste the token here, or set
# OPENARC_TELEGRAM_TOKEN. Leave empty to disable the openarc telegram command.
token = ""
# Numeric user IDs or @usernames. Everyone else is ignored.
# Empty starts pairing mode: message the bot to learn your user ID.
allowed_users = []
# How long an inline approval waits before it is denied.
approval_timeout_seconds = 120

[ui]
compact = false
theme = "arc"
`;

const RawSchema = z.object({
  agent: z
    .object({
      name: z.string().min(1).max(40).optional(),
      user_name: z.string().max(80).optional(),
      persona: z.string().max(2000).optional(),
    })
    .optional(),
  model: z
    .object({
      provider: z.enum(["ollama", "openai", "anthropic"]).optional(),
      name: z.string().optional(),
      base_url: z.union([z.string().url(), z.literal("")]).optional(),
      api_key: z.string().optional(),
      temperature: z.number().min(0).max(2).optional(),
      context_window: z.number().int().min(0).max(131072).optional(),
      max_steps: z.number().int().min(1).max(30).optional(),
      keep_alive: z.string().optional(),
    })
    .optional(),
  embed: z
    .object({
      provider: z.enum(["ollama", "openai"]).optional(),
      enabled: z.boolean().optional(),
      model: z.string().optional(),
      base_url: z.union([z.string().url(), z.literal("")]).optional(),
      api_key: z.string().optional(),
      dimensions: z.number().int().min(0).max(8192).optional(),
    })
    .optional(),
  grounding: z
    .object({
      enabled: z.boolean().optional(),
      results: z.number().int().min(1).max(20).optional(),
      max_pages: z.number().int().min(1).max(6).optional(),
    })
    .optional(),
  tools: z
    .object({
      approval: z.enum(["dangerous", "all", "none"]).optional(),
      network: z.boolean().optional(),
      shell_timeout_ms: z.number().int().min(1000).max(300_000).optional(),
    })
    .optional(),
  authoring: z
    .object({
      enabled: z.boolean().optional(),
      idle_minutes: z.number().int().min(1).max(1440).optional(),
      interval_hours: z.number().int().min(1).max(720).optional(),
      max_pending: z.number().int().min(1).max(50).optional(),
    })
    .optional(),
  telegram: z
    .object({
      token: z.string().optional(),
      allowed_users: z.array(z.union([z.string(), z.number()])).optional(),
      approval_timeout_seconds: z.number().int().min(10).max(3600).optional(),
    })
    .optional(),
  ui: z
    .object({
      compact: z.boolean().optional(),
      theme: z.enum(["arc", "contrast", "mono"]).optional(),
    })
    .optional(),
});

export function openArcHome(): string {
  return process.env["OPENARC_HOME"]?.trim() || join(homedir(), ".openarc");
}

export function loadConfig(home = openArcHome()): OpenArcConfig {
  mkdirSync(home, { recursive: true });
  const config = defaultConfig(home);

  for (const dir of [
    config.paths.workspace,
    config.paths.traces,
    config.paths.skills,
    config.paths.tools,
    config.paths.instructions,
  ]) {
    mkdirSync(dir, { recursive: true });
  }

  if (!existsSync(config.paths.configFile)) {
    writeFileSync(config.paths.configFile, DEFAULT_TOML, "utf8");
  }

  let raw: z.infer<typeof RawSchema>;
  try {
    const text = readFileSync(config.paths.configFile, "utf8");
    raw = RawSchema.parse(parse(text));
  } catch (error) {
    throw new ConfigError(
      `Could not read ${config.paths.configFile}: ${error instanceof Error ? error.message : String(error)}`,
      "Fix the TOML, or delete the file to regenerate defaults.",
    );
  }

  if (raw.agent) {
    if (raw.agent.name) config.agent.name = raw.agent.name;
    if (raw.agent.user_name !== undefined) config.agent.userName = raw.agent.user_name;
    if (raw.agent.persona) config.agent.persona = raw.agent.persona;
  }

  const fileBaseUrl = raw.model?.base_url;
  const fileEmbedModel = raw.embed?.model;
  const fileEmbedBaseUrl = raw.embed?.base_url;
  const fileEmbedDimensions = raw.embed?.dimensions;

  if (raw.model) {
    if (raw.model.provider) config.model.provider = raw.model.provider;
    if (raw.model.name !== undefined) config.model.name = raw.model.name.trim();
    if (raw.model.api_key !== undefined) config.model.apiKey = raw.model.api_key.trim();
    if (raw.model.temperature !== undefined) config.model.temperature = raw.model.temperature;
    if (raw.model.context_window !== undefined) config.model.contextWindow = raw.model.context_window;
    if (raw.model.max_steps !== undefined) config.model.maxSteps = raw.model.max_steps;
    if (raw.model.keep_alive) config.model.keepAlive = raw.model.keep_alive;
  }
  if (raw.embed) {
    if (raw.embed.provider) config.embed.provider = raw.embed.provider;
    if (raw.embed.enabled !== undefined) config.embed.enabled = raw.embed.enabled;
    if (raw.embed.model) config.embed.model = raw.embed.model.trim();
    if (raw.embed.dimensions !== undefined) config.embed.dimensions = raw.embed.dimensions;
    if (raw.embed.api_key !== undefined) config.embed.apiKey = raw.embed.api_key.trim();
  }
  if (raw.grounding) {
    if (raw.grounding.enabled !== undefined) config.grounding.enabled = raw.grounding.enabled;
    if (raw.grounding.results !== undefined) config.grounding.results = raw.grounding.results;
    if (raw.grounding.max_pages !== undefined) config.grounding.maxPages = raw.grounding.max_pages;
  }
  if (raw.tools) {
    if (raw.tools.approval) config.tools.approval = raw.tools.approval;
    if (raw.tools.network !== undefined) config.tools.network = raw.tools.network;
    if (raw.tools.shell_timeout_ms !== undefined) {
      config.tools.shellTimeoutMs = raw.tools.shell_timeout_ms;
    }
  }
  if (raw.authoring) {
    if (raw.authoring.enabled !== undefined) config.authoring.enabled = raw.authoring.enabled;
    if (raw.authoring.idle_minutes !== undefined) {
      config.authoring.idleMinutes = raw.authoring.idle_minutes;
    }
    if (raw.authoring.interval_hours !== undefined) {
      config.authoring.intervalHours = raw.authoring.interval_hours;
    }
    if (raw.authoring.max_pending !== undefined) {
      config.authoring.maxPending = raw.authoring.max_pending;
    }
  }
  if (process.env["OPENARC_AUTHORING"] !== undefined) {
    const value = process.env["OPENARC_AUTHORING"].trim().toLowerCase();
    config.authoring.enabled = value === "1" || value === "true" || value === "on";
  }
  if (raw.telegram) {
    if (raw.telegram.token !== undefined) config.telegram.token = raw.telegram.token.trim();
    if (raw.telegram.allowed_users) {
      config.telegram.allowedUsers = raw.telegram.allowed_users
        .map((entry) => String(entry).trim())
        .filter(Boolean);
    }
    if (raw.telegram.approval_timeout_seconds !== undefined) {
      config.telegram.approvalTimeoutMs = raw.telegram.approval_timeout_seconds * 1000;
    }
  }
  if (raw.ui?.compact !== undefined) config.ui.compact = raw.ui.compact;
  if (raw.ui?.theme) config.ui.theme = raw.ui.theme;

  const envProvider = process.env["OPENARC_PROVIDER"]?.trim();
  if (envProvider) {
    if (envProvider !== "ollama" && envProvider !== "openai" && envProvider !== "anthropic") {
      throw new ConfigError(
        `OPENARC_PROVIDER must be "ollama", "openai", or "anthropic".`,
        "Unset it, or set it to a supported provider.",
      );
    }
    config.model.provider = envProvider;
  }

  // Explicit base URL wins over the file, which wins over the provider default.
  // Configs written before cloud support pin the Ollama URL; treat that value
  // as unset when a cloud provider is selected so switching providers works.
  const fileBaseUrlIsLegacyOllama =
    config.model.provider !== "ollama" &&
    fileBaseUrl?.replace(/\/+$/, "") === defaultBaseUrl("ollama");
  config.model.baseUrl =
    process.env["OPENARC_BASE_URL"]?.trim() ||
    (fileBaseUrlIsLegacyOllama ? undefined : fileBaseUrl) ||
    defaultBaseUrl(config.model.provider);

  const providerEnvKey =
    process.env["OPENARC_API_KEY"]?.trim() ||
    (config.model.provider === "openai" ? process.env["OPENAI_API_KEY"]?.trim() : undefined) ||
    (config.model.provider === "anthropic" ? process.env["ANTHROPIC_API_KEY"]?.trim() : undefined);
  if (providerEnvKey) config.model.apiKey = providerEnvKey;

  if (process.env["OPENARC_MODEL"]) config.model.name = process.env["OPENARC_MODEL"].trim();

  if (!fileEmbedModel || !config.embed.model) {
    config.embed.model = DEFAULT_EMBED_MODELS[config.embed.provider];
  }
  if (fileEmbedDimensions === undefined || config.embed.dimensions === 0) {
    config.embed.dimensions = DEFAULT_EMBED_DIMENSIONS[config.embed.provider];
  }
  config.embed.baseUrl =
    process.env["OPENARC_EMBED_BASE_URL"]?.trim() ||
    fileEmbedBaseUrl ||
    (config.embed.provider === "openai" ? defaultBaseUrl("openai") : "");

  const embedEnvKey =
    process.env["OPENARC_EMBED_API_KEY"]?.trim() ||
    (config.embed.provider === "openai" ? process.env["OPENAI_API_KEY"]?.trim() : undefined) ||
    process.env["OPENARC_API_KEY"]?.trim();
  if (embedEnvKey) config.embed.apiKey = embedEnvKey;
  else if (!config.embed.apiKey && config.embed.provider === "openai") {
    config.embed.apiKey = config.model.apiKey;
  }

  if (process.env["OPENARC_TELEGRAM_TOKEN"]) {
    config.telegram.token = process.env["OPENARC_TELEGRAM_TOKEN"].trim();
  }
  if (process.env["OPENARC_TELEGRAM_ALLOW"]) {
    config.telegram.allowedUsers = process.env["OPENARC_TELEGRAM_ALLOW"]
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
  }

  return config;
}
