import type { Ledger, LedgerQuery } from "../../domain/ports";
import type { LedgerEntry, LedgerSummary } from "../../domain/types";
import type { GatewayDatabase } from "./database";

interface RequestRow {
  id: string;
  project: string;
  model: string;
  upstream: string;
  cache_hit: number;
  cache_kind: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  tokens_avoided: number;
  latency_ms: number;
  redacted_count: number;
  estimated_cost_usd: number;
  estimated_cost_avoided_usd: number;
  cost_known: number;
  status: number;
  error: string | null;
  created_at: string;
}

function percentile(values: number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export class SqliteLedger implements Ledger {
  constructor(private readonly db: GatewayDatabase) {}

  async record(entry: LedgerEntry): Promise<void> {
    this.db.raw
      .prepare(
        `INSERT INTO requests
          (id, project, model, upstream, cache_hit, cache_kind, prompt_tokens, completion_tokens,
           total_tokens, tokens_avoided, latency_ms, redacted_count, estimated_cost_usd,
           estimated_cost_avoided_usd, cost_known, status, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.project,
        entry.model,
        entry.upstream,
        entry.cacheHit ? 1 : 0,
        entry.cacheKind,
        entry.promptTokens,
        entry.completionTokens,
        entry.totalTokens,
        entry.tokensAvoided,
        entry.latencyMs,
        entry.redactedCount,
        entry.estimatedCostUsd,
        entry.estimatedCostAvoidedUsd,
        entry.costKnown ? 1 : 0,
        entry.status,
        entry.error ?? null,
        entry.createdAt.toISOString(),
      );
  }

  async summary(query: LedgerQuery = {}): Promise<LedgerSummary> {
    const rows = this.select(query);
    const requests = rows.length;
    const cacheHits = rows.filter((row) => row.cache_hit === 1).length;
    const sum = (pick: (row: RequestRow) => number) =>
      rows.reduce((total, row) => total + pick(row), 0);

    const byModel = new Map<string, { requests: number; totalTokens: number }>();
    const byProject = new Map<string, { requests: number; totalTokens: number }>();
    for (const row of rows) {
      const model = byModel.get(row.model) ?? { requests: 0, totalTokens: 0 };
      model.requests += 1;
      model.totalTokens += row.total_tokens;
      byModel.set(row.model, model);

      const project = byProject.get(row.project) ?? { requests: 0, totalTokens: 0 };
      project.requests += 1;
      project.totalTokens += row.total_tokens;
      byProject.set(row.project, project);
    }

    const latencies = rows.map((row) => row.latency_ms);

    return {
      requests,
      cacheHits,
      cacheHitRate: requests === 0 ? 0 : round(cacheHits / requests),
      promptTokens: sum((row) => row.prompt_tokens),
      completionTokens: sum((row) => row.completion_tokens),
      totalTokens: sum((row) => row.total_tokens),
      tokensAvoided: sum((row) => row.tokens_avoided),
      estimatedCostUsd: round(sum((row) => row.estimated_cost_usd), 6),
      estimatedCostAvoidedUsd: round(sum((row) => row.estimated_cost_avoided_usd), 6),
      unpricedRequests: rows.filter((row) => row.cost_known === 0 && row.cache_hit === 0).length,
      unpricedAvoidedRequests: rows.filter((row) => row.cost_known === 0 && row.cache_hit === 1).length,
      redactedCount: sum((row) => row.redacted_count),
      blocked: rows.filter((row) => row.status === 429).length,
      p50LatencyMs: percentile(latencies, 0.5),
      p95LatencyMs: percentile(latencies, 0.95),
      byModel: [...byModel.entries()]
        .map(([model, value]) => ({ model, ...value }))
        .sort((left, right) => right.requests - left.requests),
      byProject: [...byProject.entries()]
        .map(([project, value]) => ({ project, ...value }))
        .sort((left, right) => right.requests - left.requests),
    };
  }

  async tokensSince(project: string, since: Date): Promise<number> {
    const row = this.db.raw
      .prepare(
        `SELECT COALESCE(SUM(total_tokens), 0) AS total
           FROM requests WHERE project = ? AND created_at >= ? AND status < 400`,
      )
      .get(project, since.toISOString()) as { total: number } | undefined;
    return row?.total ?? 0;
  }

  private select(query: LedgerQuery): RequestRow[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (query.since) {
      clauses.push("created_at >= ?");
      params.push(query.since.toISOString());
    }
    if (query.project) {
      clauses.push("project = ?");
      params.push(query.project);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.raw
      .prepare(`SELECT * FROM requests ${where} ORDER BY created_at DESC LIMIT 50000`)
      .all(...params) as unknown as RequestRow[];
  }
}
