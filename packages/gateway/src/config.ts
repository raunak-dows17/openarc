import { homedir } from "node:os";
import { join } from "node:path";

export interface GatewayConfig {
  home: string;
  database: string;
  port: number;
  host: string;
  upstreamUrl: string;
  upstreamKey: string;
  upstreamRetries: number;
  cache: {
    enabled: boolean;
    ttlSeconds: number;
    threshold: number;
  };
  embed: {
    baseUrl: string;
    model: string;
  };
  budget: {
    dailyTokenCap: number;
    projectCaps: Record<string, number>;
  };
  redact: boolean;
}

function flag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  return !["0", "false", "off", "no"].includes(value.trim().toLowerCase());
}

function number(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/** `OPENARC_BUDGET_PROJECT_CAPS="docs=200000,code=500000"` */
function parseProjectCaps(value: string | undefined): Record<string, number> {
  if (!value) return {};
  const caps: Record<string, number> = {};
  for (const pair of value.split(",")) {
    const [project, cap] = pair.split("=").map((part) => part?.trim());
    if (!project || !cap) continue;
    const parsed = Number(cap);
    if (Number.isFinite(parsed) && parsed > 0) caps[project] = parsed;
  }
  return caps;
}

/** Configuration is environment-first so the gateway runs with zero setup. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const home = env["OPENARC_HOME"]?.trim() || join(homedir(), ".openarc");
  const upstreamUrl = env["OPENARC_UPSTREAM_URL"]?.trim() || "http://127.0.0.1:11434/v1";
  const embedBase =
    env["OPENARC_EMBED_URL"]?.trim() ||
    upstreamUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "") ||
    "http://127.0.0.1:11434";

  return {
    home,
    database: env["OPENARC_GATEWAY_DB"]?.trim() || join(home, "gateway.db"),
    port: number(env["OPENARC_GATEWAY_PORT"], 8787),
    host: env["OPENARC_GATEWAY_HOST"]?.trim() || "127.0.0.1",
    upstreamUrl,
    upstreamKey: env["OPENARC_UPSTREAM_KEY"]?.trim() ?? "",
    upstreamRetries: number(env["OPENARC_UPSTREAM_RETRIES"], 1),
    cache: {
      enabled: flag(env["OPENARC_CACHE"], true),
      ttlSeconds: number(env["OPENARC_CACHE_TTL_SECONDS"], 3600),
      threshold: number(env["OPENARC_CACHE_THRESHOLD"], 0.93),
    },
    embed: {
      baseUrl: embedBase,
      model: env["OPENARC_EMBED_MODEL"]?.trim() || "nomic-embed-text",
    },
    budget: {
      dailyTokenCap: number(env["OPENARC_BUDGET_DAILY_TOKENS"], 0),
      projectCaps: parseProjectCaps(env["OPENARC_BUDGET_PROJECT_CAPS"]),
    },
    redact: flag(env["OPENARC_REDACT"], true),
  };
}
