import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentProfile } from "../domain/entities";

export type ApprovalMode = "dangerous" | "all" | "none";
export type ModelProvider = "ollama" | "openai" | "anthropic";
export type EmbedProvider = "ollama" | "openai";

export const DEFAULT_BASE_URLS: Record<ModelProvider, string> = {
  ollama: "http://127.0.0.1:11434",
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
};

export const DEFAULT_EMBED_MODELS: Record<EmbedProvider, string> = {
  ollama: "nomic-embed-text",
  openai: "text-embedding-3-small",
};

export const DEFAULT_EMBED_DIMENSIONS: Record<EmbedProvider, number> = {
  ollama: 768,
  openai: 1536,
};

export function defaultBaseUrl(provider: ModelProvider): string {
  return DEFAULT_BASE_URLS[provider];
}

export interface OpenArcPaths {
  home: string;
  db: string;
  workspace: string;
  traces: string;
  skills: string;
  tools: string;
  instructions: string;
  log: string;
  configFile: string;
}

export interface OpenArcConfig {
  paths: OpenArcPaths;
  agent: {
    name: string;
    userName: string;
    persona: string;
  };
  model: {
    provider: ModelProvider;
    name: string;
    baseUrl: string;
    /** Cloud providers only. Prefer env vars so the key stays out of TOML. */
    apiKey: string;
    temperature: number;
    contextWindow: number;
    maxSteps: number;
    keepAlive: string;
  };
  embed: {
    provider: EmbedProvider;
    enabled: boolean;
    model: string;
    /** Empty means the chat endpoint (Ollama) or the provider default. */
    baseUrl: string;
    apiKey: string;
    /** Informational; must match the embedding model's output size. */
    dimensions: number;
  };
  grounding: {
    enabled: boolean;
    results: number;
    maxPages: number;
  };
  tools: {
    approval: ApprovalMode;
    network: boolean;
    shellTimeoutMs: number;
  };
  authoring: {
    /** Lets the daemon draft skills/tools while idle. Drafts still need approval. */
    enabled: boolean;
    idleMinutes: number;
    intervalHours: number;
    maxPending: number;
  };
  telegram: {
    token: string;
    /** Numeric user IDs or @usernames. Empty means pairing mode. */
    allowedUsers: string[];
    approvalTimeoutMs: number;
  };
  ui: {
    compact: boolean;
    theme: "arc" | "contrast" | "mono";
  };
}

export function defaultConfig(home = join(homedir(), ".openarc")): OpenArcConfig {
  return {
    paths: {
      home,
      db: join(home, "openarc.db"),
      workspace: join(home, "workspace"),
      traces: join(home, "traces"),
      skills: join(home, "skills"),
      tools: join(home, "tools"),
      instructions: join(home, "instructions"),
      log: join(home, "openarc.log"),
      configFile: join(home, "config.toml"),
    },
    agent: {
      name: "Arc",
      userName: "",
      persona: "a calm, precise local agent who prefers evidence over vibes.",
    },
    model: {
      provider: "ollama",
      name: "",
      baseUrl: DEFAULT_BASE_URLS.ollama,
      apiKey: "",
      temperature: 0.4,
      contextWindow: 0,
      maxSteps: 6,
      keepAlive: "5m",
    },
    embed: {
      provider: "ollama",
      enabled: true,
      model: DEFAULT_EMBED_MODELS.ollama,
      baseUrl: "",
      apiKey: "",
      dimensions: DEFAULT_EMBED_DIMENSIONS.ollama,
    },
    grounding: {
      enabled: true,
      results: 5,
      maxPages: 2,
    },
    tools: {
      approval: "dangerous",
      network: true,
      shellTimeoutMs: 30_000,
    },
    authoring: {
      enabled: false,
      idleMinutes: 30,
      intervalHours: 24,
      maxPending: 8,
    },
    telegram: {
      token: "",
      allowedUsers: [],
      approvalTimeoutMs: 120_000,
    },
    ui: {
      compact: false,
      theme: "arc",
    },
  };
}

export function profileFrom(config: OpenArcConfig): AgentProfile {
  return {
    agentName: config.agent.name,
    userName: config.agent.userName,
    persona: config.agent.persona,
  };
}
