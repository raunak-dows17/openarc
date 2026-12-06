import { createGatewayServer } from "../adapters/http/server";
import { createRuntime } from "../composition";
import { loadConfig, type GatewayConfig } from "../config";
import { Redactor } from "../domain/redaction";
import { heading, printError, row, style, table } from "./style";

export interface CliFlags {
  port?: number;
  host?: string;
  upstream?: string;
  since?: string;
  project?: string;
  json?: boolean;
}

function configWith(flags: CliFlags): GatewayConfig {
  const config = loadConfig();
  return {
    ...config,
    ...(flags.port ? { port: flags.port } : {}),
    ...(flags.host ? { host: flags.host } : {}),
    ...(flags.upstream ? { upstreamUrl: flags.upstream } : {}),
  };
}

function sinceDate(value: string | undefined): Date | undefined {
  if (!value || value === "all") return undefined;
  const match = /^(\d+)([mhd])$/.exec(value);
  if (!match) return undefined;
  const amount = Number(match[1]);
  const ms = match[2] === "m" ? 60_000 : match[2] === "h" ? 3_600_000 : 86_400_000;
  return new Date(Date.now() - amount * ms);
}

export async function runServe(flags: CliFlags): Promise<void> {
  const config = configWith(flags);
  const runtime = createRuntime(config);
  const server = createGatewayServer({
    gateway: runtime.gateway,
    ledger: runtime.ledger,
    upstream: runtime.upstream,
    cacheStats: () => runtime.cacheStore.stats(new Date()),
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, resolve);
  });

  const base = `http://${config.host}:${config.port}`;
  console.log("");
  console.log(heading("openarc gateway"));
  console.log(row("endpoint", `${base}/v1`));
  console.log(row("upstream", `${runtime.upstream.name} · ${config.upstreamUrl}`));
  console.log(row("cache", config.cache.enabled ? `on · ttl ${config.cache.ttlSeconds}s · threshold ${config.cache.threshold}` : "off"));
  console.log(row("redaction", config.redact ? "on" : "off"));
  console.log(
    row(
      "budget",
      config.budget.dailyTokenCap > 0
        ? `${config.budget.dailyTokenCap.toLocaleString()} tokens/day`
        : "unlimited",
    ),
  );
  console.log(row("ledger", config.database));
  console.log("");
  console.log(style.dim("  Point any OpenAI-compatible client at the endpoint above."));
  console.log(style.dim(`  Try: curl ${base}/status`));
  console.log("");

  const shutdown = () => {
    server.close();
    runtime.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

export async function runStatus(flags: CliFlags): Promise<void> {
  const runtime = createRuntime(configWith(flags));
  try {
    const since = sinceDate(flags.since ?? "24h");
    const summary = await runtime.ledger.summary({
      ...(since ? { since } : {}),
      ...(flags.project ? { project: flags.project } : {}),
    });
    const cache = await runtime.cacheStore.stats(new Date());

    if (flags.json) {
      console.log(JSON.stringify({ summary, cache }, null, 2));
      return;
    }

    console.log("");
    console.log(heading(`gateway status · last ${flags.since ?? "24h"}`));
    console.log(row("requests", String(summary.requests)));
    console.log(
      row(
        "cache hits",
        `${summary.cacheHits} (${(summary.cacheHitRate * 100).toFixed(1)}%) · ${cache.entries} live entries`,
      ),
    );
    console.log(row("tokens", `${summary.totalTokens.toLocaleString()} spent · ${summary.tokensAvoided.toLocaleString()} avoided`));
    console.log(row("latency", `p50 ${summary.p50LatencyMs} ms · p95 ${summary.p95LatencyMs} ms`));
    console.log(row("redactions", String(summary.redactedCount)));
    console.log(row("blocked", String(summary.blocked)));
    if (summary.unpricedRequests > 0) {
      console.log(row("unpriced", `${summary.unpricedRequests} requests had no published price`));
    }
    if (summary.unpricedAvoidedRequests > 0) {
      console.log(
        row(
          "avoided cost",
          `unknown for ${summary.unpricedAvoidedRequests} cached replies (local model has no list price)`,
        ),
      );
    }
    console.log(
      row(
        "cost",
        summary.estimatedCostUsd > 0 || summary.estimatedCostAvoidedUsd > 0
          ? `$${summary.estimatedCostUsd.toFixed(4)} spent · $${summary.estimatedCostAvoidedUsd.toFixed(4)} avoided (estimate)`
          : "$0.00 (local inference)",
      ),
    );

    if (summary.byProject.length > 0) {
      console.log("");
      console.log(heading("by project"));
      console.log(
        table(
          summary.byProject.map((entry) => [
            entry.project,
            String(entry.requests),
            entry.totalTokens.toLocaleString(),
          ]),
          ["project", "requests", "tokens"],
        ),
      );
    }

    if (summary.byModel.length > 0) {
      console.log("");
      console.log(heading("by model"));
      console.log(
        table(
          summary.byModel.map((entry) => [
            entry.model,
            String(entry.requests),
            entry.totalTokens.toLocaleString(),
          ]),
          ["model", "requests", "tokens"],
        ),
      );
    }
    console.log("");
  } finally {
    runtime.close();
  }
}

export async function runCache(action: string | undefined, flags: CliFlags): Promise<void> {
  const runtime = createRuntime(configWith(flags));
  try {
    const now = new Date();
    if (action === "clear") {
      const removed = await runtime.cacheStore.clear();
      console.log(`cleared ${removed} cache ${removed === 1 ? "entry" : "entries"}`);
      return;
    }
    if (action === "prune") {
      const removed = await runtime.cacheStore.prune(now);
      console.log(`pruned ${removed} expired ${removed === 1 ? "entry" : "entries"}`);
      return;
    }
    const stats = await runtime.cacheStore.stats(now);
    console.log("");
    console.log(heading("cache"));
    console.log(row("live entries", String(stats.entries)));
    console.log(row("expired", String(stats.expired)));
    console.log(row("hits served", String(stats.hits)));
    console.log("");
  } finally {
    runtime.close();
  }
}

/** Shows exactly what the model would see. Useful in demos and for debugging. */
export function runRedact(text: string): void {
  if (!text.trim()) {
    printError("Give some text to redact.", 'Example: openarc redact "email me at a@b.com"');
    process.exitCode = 1;
    return;
  }
  const result = new Redactor().redact(text);
  console.log("");
  console.log(heading("redacted"));
  console.log(`  ${result.text}`);
  console.log("");
  if (result.count === 0) {
    console.log(style.dim("  Nothing detected."));
  } else {
    console.log(heading("placeholders"));
    for (const [placeholder, value] of result.map) {
      console.log(row(placeholder, value));
    }
  }
  console.log("");
}

export function printHelp(): void {
  const lines = [
    "",
    heading("openarc — local AI gateway"),
    "",
    "  One OpenAI-compatible endpoint in front of your models, with a semantic",
    "  cache, reversible PII redaction, daily token budgets, and a request ledger.",
    "",
    heading("usage"),
    "  openarc serve [--port 8787] [--host 127.0.0.1] [--upstream URL]",
    "  openarc status [--since 24h] [--project name] [--json]",
    "  openarc cache [stats|clear|prune]",
    '  openarc redact "<text>"',
    "  openarc bench [--model qwen3:8b] [--file workload.json] [--limit n] [--max-tokens 256] [--reasoning-effort none] [--write]",    "  openarc version",
    "",
    heading("environment"),
    "  OPENARC_UPSTREAM_URL          model server base URL (default Ollama /v1)",
    "  OPENARC_UPSTREAM_KEY          bearer token for a paid upstream",
    "  OPENARC_UPSTREAM_RETRIES      extra attempts after a dropped connection (default 1)",
    "  OPENARC_CACHE                 on|off (default on)",
    "  OPENARC_CACHE_TTL_SECONDS     cache lifetime (default 3600)",
    "  OPENARC_CACHE_THRESHOLD       cosine threshold for semantic hits (default 0.93)",
    "  OPENARC_EMBED_MODEL           embedding model for similarity (default nomic-embed-text)",
    "  OPENARC_REDACT                on|off (default on)",
    "  OPENARC_BUDGET_DAILY_TOKENS   daily cap per project, 0 = unlimited",
    '  OPENARC_BUDGET_PROJECT_CAPS   "docs=200000,code=500000"',
    "",
    heading("request headers"),
    "  x-openarc-project             tag a request for budgets and reporting",
    "  x-openarc-no-cache            bypass the cache for this request",
    "",
  ];
  console.log(lines.join("\n"));
}
