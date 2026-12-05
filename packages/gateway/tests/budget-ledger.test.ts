import { describe, expect, it } from "vitest";
import { BudgetGuard } from "../src/application/budget";
import { SqliteLedger } from "../src/adapters/storage/ledger";
import { GatewayDatabase } from "../src/adapters/storage/database";
import type { LedgerEntry } from "../src/domain/types";
import { FixedClock } from "./helpers/fakes";

function entry(overrides: Partial<LedgerEntry> = {}): LedgerEntry {
  return {
    id: crypto.randomUUID(),
    project: "default",
    model: "qwen3:8b",
    upstream: "fake",
    cacheHit: false,
    cacheKind: "none",
    promptTokens: 100,
    completionTokens: 50,
    totalTokens: 150,
    tokensAvoided: 0,
    latencyMs: 10,
    redactedCount: 0,
    estimatedCostUsd: 0,
    estimatedCostAvoidedUsd: 0,
    costKnown: true,
    status: 200,
    createdAt: new Date("2026-02-01T10:00:00.000Z"),
    ...overrides,
  };
}

function setup(dailyTokenCap: number, projectCaps?: Record<string, number>) {
  const db = new GatewayDatabase(":memory:");
  const ledger = new SqliteLedger(db);
  const clock = new FixedClock(new Date("2026-02-01T10:00:00.000Z"));
  const budget = new BudgetGuard({
    ledger,
    clock,
    options: { dailyTokenCap, ...(projectCaps ? { projectCaps } : {}) },
  });
  return { db, ledger, clock, budget };
}

describe("ledger", () => {
  it("aggregates requests, tokens, cache hits, and latency percentiles", async () => {
    const { db, ledger } = setup(0);
    await ledger.record(entry({ latencyMs: 10 }));
    await ledger.record(entry({ latencyMs: 20, cacheHit: true, cacheKind: "exact", tokensAvoided: 150 }));
    await ledger.record(entry({ latencyMs: 900, redactedCount: 3 }));

    const summary = await ledger.summary();
    expect(summary.requests).toBe(3);
    expect(summary.cacheHits).toBe(1);
    expect(summary.cacheHitRate).toBeCloseTo(0.3333, 3);
    expect(summary.totalTokens).toBe(450);
    expect(summary.tokensAvoided).toBe(150);
    expect(summary.redactedCount).toBe(3);
    expect(summary.p50LatencyMs).toBe(20);
    expect(summary.p95LatencyMs).toBe(900);
    expect(summary.byModel[0]).toEqual({ model: "qwen3:8b", requests: 3, totalTokens: 450 });
    db.close();
  });

  it("counts blocked requests and unpriced models", async () => {
    const { db, ledger } = setup(0);
    await ledger.record(entry({ status: 429, error: "budget" }));
    await ledger.record(entry({ costKnown: false }));

    const summary = await ledger.summary();
    expect(summary.blocked).toBe(1);
    expect(summary.unpricedRequests).toBe(1);
    db.close();
  });

  it("separates unknown spend from unknown avoided cost", async () => {
    const { db, ledger } = setup(0);
    await ledger.record(entry({ costKnown: false }));
    await ledger.record(entry({ costKnown: false, cacheHit: true, cacheKind: "exact", tokensAvoided: 150 }));

    const summary = await ledger.summary();
    expect(summary.unpricedRequests).toBe(1);
    expect(summary.unpricedAvoidedRequests).toBe(1);
    db.close();
  });

  it("filters by project and time window", async () => {
    const { db, ledger } = setup(0);
    await ledger.record(entry({ project: "docs", createdAt: new Date("2026-02-01T09:00:00.000Z") }));
    await ledger.record(entry({ project: "code", createdAt: new Date("2026-02-01T11:00:00.000Z") }));

    expect((await ledger.summary({ project: "docs" })).requests).toBe(1);
    expect((await ledger.summary({ since: new Date("2026-02-01T10:30:00.000Z") })).requests).toBe(1);
    db.close();
  });

  it("sums tokens per project since a moment, ignoring failures", async () => {
    const { db, ledger } = setup(0);
    await ledger.record(entry({ project: "docs" }));
    await ledger.record(entry({ project: "docs", status: 500 }));
    await ledger.record(entry({ project: "code", totalTokens: 999 }));

    expect(await ledger.tokensSince("docs", new Date("2026-02-01T00:00:00.000Z"))).toBe(150);
    expect(await ledger.tokensSince("code", new Date("2026-02-01T00:00:00.000Z"))).toBe(999);
    db.close();
  });
});

describe("budget guard", () => {
  it("allows requests under the cap", async () => {
    const { db, ledger, budget } = setup(1000);
    await ledger.record(entry({ totalTokens: 400 }));
    await expect(budget.check("default")).resolves.toBeUndefined();
    db.close();
  });

  it("blocks once the daily cap is spent", async () => {
    const { db, ledger, budget } = setup(1000);
    await ledger.record(entry({ totalTokens: 1000 }));
    await expect(budget.check("default")).rejects.toThrow(/daily budget/i);
    db.close();
  });

  it("keeps projects independent", async () => {
    const { db, ledger, budget } = setup(1000);
    await ledger.record(entry({ project: "docs", totalTokens: 1000 }));
    await expect(budget.check("docs")).rejects.toThrow(/daily budget/i);
    await expect(budget.check("code")).resolves.toBeUndefined();
    db.close();
  });

  it("honours a tighter per-project cap", async () => {
    const { db, ledger, budget } = setup(1_000_000, { docs: 100 });
    await ledger.record(entry({ project: "docs", totalTokens: 150 }));
    expect(budget.capFor("docs")).toBe(100);
    await expect(budget.check("docs")).rejects.toThrow(/daily budget/i);
    db.close();
  });

  it("resets at the start of the next day", async () => {
    const { db, ledger, clock, budget } = setup(1000);
    await ledger.record(entry({ totalTokens: 1000 }));
    await expect(budget.check("default")).rejects.toThrow();

    clock.set(new Date("2026-02-02T00:01:00.000Z"));
    await expect(budget.check("default")).resolves.toBeUndefined();
    db.close();
  });

  it("is unlimited when the cap is zero", async () => {
    const { db, ledger, budget } = setup(0);
    await ledger.record(entry({ totalTokens: 10_000_000 }));
    await expect(budget.check("default")).resolves.toBeUndefined();
    db.close();
  });
});
