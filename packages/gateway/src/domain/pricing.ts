import type { TokenUsage } from "./types";

/**
 * Published list prices in USD per 1M tokens. This is an estimate table, not an
 * invoice: update `PRICE_TABLE_VERSION` and `PRICE_TABLE_AS_OF` whenever it changes.
 * Local models are free by definition, so they are never looked up here.
 */
export const PRICE_TABLE_VERSION = "2026-01";
export const PRICE_TABLE_AS_OF = "2026-01-15";

interface ModelPrice {
  inputPerMillion: number;
  outputPerMillion: number;
}

const PRICES: Record<string, ModelPrice> = {
  "gpt-4.1": { inputPerMillion: 2.0, outputPerMillion: 8.0 },
  "gpt-4.1-mini": { inputPerMillion: 0.4, outputPerMillion: 1.6 },
  "gpt-4o": { inputPerMillion: 2.5, outputPerMillion: 10.0 },
  "gpt-4o-mini": { inputPerMillion: 0.15, outputPerMillion: 0.6 },
  "claude-sonnet-4-5": { inputPerMillion: 3.0, outputPerMillion: 15.0 },
  "claude-haiku-4-5": { inputPerMillion: 1.0, outputPerMillion: 5.0 },
  "claude-opus-4-1": { inputPerMillion: 15.0, outputPerMillion: 75.0 },
};

export interface CostEstimate {
  usd: number;
  known: boolean;
}

/** Strips provider prefixes and tags: `openai/gpt-4o-mini:latest` -> `gpt-4o-mini`. */
export function normalizeModelName(model: string): string {
  const withoutProvider = model.includes("/") ? (model.split("/").pop() ?? model) : model;
  return withoutProvider.split(":")[0]?.trim().toLowerCase() ?? "";
}

function priceFor(model: string): ModelPrice | undefined {
  const name = normalizeModelName(model);
  if (PRICES[name]) return PRICES[name];
  // Match a dated snapshot such as `gpt-4o-2024-08-06` against `gpt-4o`.
  return Object.entries(PRICES)
    .filter(([key]) => name.startsWith(`${key}-`))
    .sort((left, right) => right[0].length - left[0].length)[0]?.[1];
}

/**
 * Estimates what a request would cost on a paid API. Local models return a
 * known zero; an unrecognised cloud model returns `known: false` so callers can
 * avoid presenting a fabricated number as fact.
 */
export function estimateCost(usage: TokenUsage, model: string, local: boolean): CostEstimate {
  if (local) return { usd: 0, known: true };
  const price = priceFor(model);
  if (!price) return { usd: 0, known: false };
  const usd =
    (usage.promptTokens / 1_000_000) * price.inputPerMillion +
    (usage.completionTokens / 1_000_000) * price.outputPerMillion;
  return { usd, known: true };
}

export function knownPricedModels(): string[] {
  return Object.keys(PRICES).sort();
}
