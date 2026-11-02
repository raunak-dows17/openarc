import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentProfile } from "../domain/entities";

export type ApprovalMode = "dangerous" | "all" | "none";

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
    provider: "ollama";
    name: string;
    baseUrl: string;
    temperature: number;
    contextWindow: number;
    maxSteps: number;
    keepAlive: string;
  };
  embed: {
    enabled: boolean;
    model: string;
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
  telegram: {
    token: string;
    /** Numeric user IDs or @usernames. Empty means pairing mode. */
    allowedUsers: string[];
    approvalTimeoutMs: number;
  };
  ui: {
    compact: boolean;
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
      baseUrl: "http://127.0.0.1:11434",
      temperature: 0.4,
      contextWindow: 0,
      maxSteps: 6,
      keepAlive: "5m",
    },
    embed: {
      enabled: true,
      model: "nomic-embed-text",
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
    telegram: {
      token: "",
      allowedUsers: [],
      approvalTimeoutMs: 120_000,
    },
    ui: {
      compact: false,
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
