import { describe, expect, it } from "vitest";
import type { KnowledgeEntry } from "../src/domain/entities";
import {
  classifyQueryKind,
  TTL_SECONDS,
  formatAge,
  isFresh,
  ttlSecondsFor,
} from "../src/domain/value-objects/Freshness";
import { decideGrounding, isConversational } from "../src/domain/services/GroundingGate";

const NOW = new Date("2026-11-01T12:00:00Z");

function entry(overrides: Partial<KnowledgeEntry> = {}): KnowledgeEntry {
  return {
    id: "k1",
    claim: "Node 26 is current",
    kind: "web_fact",
    fetchedAt: NOW,
    verifiedAt: NOW,
    ttlSeconds: TTL_SECONDS.web_fact,
    confidence: 0.8,
    useCount: 0,
    ...overrides,
  };
}

describe("freshness", () => {
  it("keeps web facts fresh for 24 hours", () => {
    const fresh = entry({ verifiedAt: new Date(NOW.getTime() - 23 * 3600_000) });
    const stale = entry({ verifiedAt: new Date(NOW.getTime() - 25 * 3600_000) });
    expect(isFresh(fresh, NOW)).toBe(true);
    expect(isFresh(stale, NOW)).toBe(false);
    expect(ttlSecondsFor("web_fact")).toBe(86_400);
  });

  it("never expires personal knowledge", () => {
    const personal = entry({ kind: "personal", verifiedAt: new Date(0), ttlSeconds: Number.POSITIVE_INFINITY });
    expect(isFresh(personal, NOW)).toBe(true);
  });

  it("expires volatile knowledge after an hour", () => {
    const stale = entry({ kind: "volatile", ttlSeconds: TTL_SECONDS.volatile, verifiedAt: new Date(NOW.getTime() - 3601_000) });
    expect(isFresh(stale, NOW)).toBe(false);
  });

  it("classifies time-sensitive questions as volatile", () => {
    expect(classifyQueryKind("what is the latest iPhone price today")).toBe("volatile");
    expect(classifyQueryKind("explain how TCP handshakes work")).toBe("web_fact");
  });

  it("formats age in human units", () => {
    expect(formatAge(30)).toBe("30s ago");
    expect(formatAge(120)).toBe("2m ago");
    expect(formatAge(7200)).toBe("2h ago");
    expect(formatAge(172800)).toBe("2d ago");
  });
});

describe("grounding gate", () => {
  const base = { query: "what is the current node version", enabled: true, hits: [] as Array<{ fresh: boolean; score: number }> };

  it("searches when memory has nothing", () => {
    expect(decideGrounding(base)).toEqual({ action: "search", reason: "no-memory" });
  });

  it("skips the web when memory is fresh and covers the query", () => {
    const decision = decideGrounding({ ...base, hits: [{ fresh: true, score: 0.8 }] });
    expect(decision).toEqual({ action: "skip", reason: "high-coverage" });
  });

  it("re-fetches when any relevant memory is stale", () => {
    const decision = decideGrounding({ ...base, hits: [{ fresh: true, score: 0.9 }, { fresh: false, score: 0.9 }] });
    expect(decision).toEqual({ action: "search", reason: "stale-memory" });
  });

  it("searches when fresh memory does not cover the query", () => {
    const decision = decideGrounding({ ...base, hits: [{ fresh: true, score: 0.3 }] });
    expect(decision).toEqual({ action: "search", reason: "no-memory" });
  });

  it("skips small talk", () => {
    expect(isConversational("hey there")).toBe(true);
    expect(isConversational("/help")).toBe(true);
    expect(isConversational("say hi in three words")).toBe(true);
    expect(isConversational("who are you?")).toBe(true);
    expect(isConversational("tell me the latest news")).toBe(false);
    expect(decideGrounding({ ...base, query: "hello" })).toEqual({ action: "skip", reason: "conversational" });
  });

  it("honours an explicit force", () => {
    expect(decideGrounding({ ...base, force: true, hits: [{ fresh: true, score: 1 }] })).toEqual({
      action: "search",
      reason: "forced",
    });
  });
});
