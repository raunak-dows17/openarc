import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse } from "smol-toml";
import { z } from "zod";
import { ConfigError } from "../../domain/errors";
import { defaultConfig, type OpenArcConfig } from "../../application/config";

const DEFAULT_TOML = `# openarc configuration
# Everything here is local. No account, no telemetry.

[agent]
name = "Arc"
user_name = ""
persona = "a calm, precise local agent who prefers evidence over vibes."

[model]
provider = "ollama"
# Leave empty to auto-pick the best installed model.
name = ""
base_url = "http://127.0.0.1:11434"
temperature = 0.4
# 0 = size it automatically from RAM and the model's KV cache.
context_window = 0
max_steps = 6
keep_alive = "5m"

[embed]
enabled = true
model = "nomic-embed-text"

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

[telegram]
# Create a bot with @BotFather and paste the token here, or set
# OPENARC_TELEGRAM_TOKEN. Leave empty to disable `openarc telegram`.
token = ""
# Numeric user IDs or @usernames. Everyone else is ignored.
# Empty starts pairing mode: message the bot to learn your user ID.
allowed_users = []
# How long an inline approval waits before it is denied.
approval_timeout_seconds = 120

[ui]
compact = false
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
      provider: z.literal("ollama").optional(),
      name: z.string().optional(),
      base_url: z.string().url().optional(),
      temperature: z.number().min(0).max(2).optional(),
      context_window: z.number().int().min(0).max(131072).optional(),
      max_steps: z.number().int().min(1).max(30).optional(),
      keep_alive: z.string().optional(),
    })
    .optional(),
  embed: z
    .object({
      enabled: z.boolean().optional(),
      model: z.string().optional(),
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
  telegram: z
    .object({
      token: z.string().optional(),
      allowed_users: z.array(z.union([z.string(), z.number()])).optional(),
      approval_timeout_seconds: z.number().int().min(10).max(3600).optional(),
    })
    .optional(),
  ui: z.object({ compact: z.boolean().optional() }).optional(),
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
  if (raw.model) {
    if (raw.model.name !== undefined) config.model.name = raw.model.name;
    if (raw.model.base_url) config.model.baseUrl = raw.model.base_url;
    if (raw.model.temperature !== undefined) config.model.temperature = raw.model.temperature;
    if (raw.model.context_window !== undefined) config.model.contextWindow = raw.model.context_window;
    if (raw.model.max_steps !== undefined) config.model.maxSteps = raw.model.max_steps;
    if (raw.model.keep_alive) config.model.keepAlive = raw.model.keep_alive;
  }
  if (raw.embed) {
    if (raw.embed.enabled !== undefined) config.embed.enabled = raw.embed.enabled;
    if (raw.embed.model) config.embed.model = raw.embed.model;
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

  if (process.env["OPENARC_MODEL"]) config.model.name = process.env["OPENARC_MODEL"];
  if (process.env["OPENARC_BASE_URL"]) config.model.baseUrl = process.env["OPENARC_BASE_URL"];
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
