import { createHash } from "node:crypto";
import { BudgetGuard } from "./application/budget";
import { SemanticCache } from "./application/cache";
import { Gateway } from "./application/pipeline";
import { OllamaEmbedder } from "./adapters/embed/ollamaEmbedder";
import { SqliteCacheStore } from "./adapters/storage/cacheStore";
import { GatewayDatabase } from "./adapters/storage/database";
import { SqliteLedger } from "./adapters/storage/ledger";
import { OpenAiCompatibleUpstream } from "./adapters/upstream/openaiCompatible";
import { loadConfig, type GatewayConfig } from "./config";
import type { Clock, Embedder, Ledger, UpstreamClient } from "./domain/ports";
import { Redactor } from "./domain/redaction";

export interface RuntimeOverrides {
  upstream?: UpstreamClient;
  embedder?: Embedder;
  ledger?: Ledger;
  clock?: Clock;
}

export interface GatewayRuntime {
  config: GatewayConfig;
  db: GatewayDatabase;
  ledger: Ledger;
  cacheStore: SqliteCacheStore;
  cache: SemanticCache;
  budget: BudgetGuard;
  gateway: Gateway;
  upstream: UpstreamClient;
  close(): void;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Wires the gateway. Every collaborator is injectable so tests need no network. */
export function createRuntime(
  config: GatewayConfig = loadConfig(),
  overrides: RuntimeOverrides = {},
): GatewayRuntime {
  const db = new GatewayDatabase(config.database);
  const clock: Clock = overrides.clock ?? { now: () => new Date() };
  const ledger = overrides.ledger ?? new SqliteLedger(db);
  const cacheStore = new SqliteCacheStore(db);
  const embedder =
    overrides.embedder ??
    new OllamaEmbedder({ baseUrl: config.embed.baseUrl, model: config.embed.model });
  const upstream =
    overrides.upstream ??
    new OpenAiCompatibleUpstream({
      baseUrl: config.upstreamUrl,
      retries: config.upstreamRetries,
      ...(config.upstreamKey ? { apiKey: config.upstreamKey } : {}),
    });

  const cache = new SemanticCache({
    store: cacheStore,
    embedder,
    clock,
    options: {
      enabled: config.cache.enabled,
      ttlSeconds: config.cache.ttlSeconds,
      threshold: config.cache.threshold,
      hash: sha256,
      onSkip: (reason) => {
        // Only the surprising case is worth a warning: the others are normal.
        if (reason !== "empty answer") return;
        process.stderr.write(
          "openarc: a response had no content, so it was not cached. " +
            "A reasoning model may be spending the whole token budget on thinking; " +
            "raise max_tokens or send reasoning_effort: \"none\".\n",
        );
      },
    },
  });

  const budget = new BudgetGuard({
    ledger,
    clock,
    options: {
      dailyTokenCap: config.budget.dailyTokenCap,
      ...(config.budget.projectCaps ? { projectCaps: config.budget.projectCaps } : {}),
    },
  });

  const gateway = new Gateway({
    upstream,
    ledger,
    cache,
    budget,
    redactor: new Redactor(),
    clock,
    options: { redact: config.redact, cacheEnabled: config.cache.enabled },
  });

  return {
    config,
    db,
    ledger,
    cacheStore,
    cache,
    budget,
    gateway,
    upstream,
    close: () => db.close(),
  };
}
