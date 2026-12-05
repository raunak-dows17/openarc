import type { KnowledgeEntry, KnowledgeKind } from "../entities";

/**
 * Knowledge is only as good as its freshness. These TTLs are the heart of
 * openarc's grounding policy: reuse what is still fresh, re-fetch what is not.
 */
export const TTL_SECONDS: Record<KnowledgeKind, number> = {
  volatile: 60 * 60, // news, prices, releases, "latest": 1 hour
  web_fact: 24 * 60 * 60, // general web facts: 24 hours
  reference: 7 * 24 * 60 * 60, // docs, definitions: 7 days
  personal: Number.POSITIVE_INFINITY, // the user is the source of truth
  procedure: 30 * 24 * 60 * 60, // learned workflows: 30 days
};

export function ttlSecondsFor(kind: KnowledgeKind): number {
  return TTL_SECONDS[kind];
}

export function isFresh(entry: KnowledgeEntry, now: Date): boolean {
  if (!Number.isFinite(entry.ttlSeconds)) return true;
  return now.getTime() - entry.verifiedAt.getTime() <= entry.ttlSeconds * 1000;
}

export function ageSeconds(entry: KnowledgeEntry, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - entry.verifiedAt.getTime()) / 1000));
}

export function formatAge(seconds: number): string {
  if (!Number.isFinite(seconds)) return "always fresh";
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

export function freshnessLabel(entry: KnowledgeEntry, now: Date): string {
  const age = formatAge(ageSeconds(entry, now));
  return isFresh(entry, now) ? `verified ${age}` : `STALE · verified ${age}`;
}

const VOLATILE_PATTERN =
  /\b(latest|today|tonight|now|current|currently|price|stock|weather|forecast|news|release[ds]?|version|score|who won|election|schedule|outage|down|up right now)\b/i;

export function classifyQueryKind(query: string): KnowledgeKind {
  return VOLATILE_PATTERN.test(query) ? "volatile" : "web_fact";
}
