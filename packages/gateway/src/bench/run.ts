import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AddressInfo } from "node:net";
import { createGatewayServer } from "../adapters/http/server";
import { createRuntime } from "../composition";
import { loadConfig } from "../config";
import { heading, row, style, table } from "../cli/style";
import { DEFAULT_WORKLOAD, parseWorkload, type WorkloadPrompt } from "./workload";

export interface BenchFlags {
  model?: string;
  file?: string;
  url?: string;
  upstream?: string;
  limit?: number;
  maxTokens?: number;
  write?: boolean;
  json?: boolean;
}

interface Sample {
  id: string;
  latencyMs: number;
  totalTokens: number;
  cache: string;
  redacted: number;
  leakedPlaceholder: boolean;
}

interface Phase {
  name: string;
  samples: Sample[];
}

function percentile(values: number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function summarize(phase: Phase) {
  const latencies = phase.samples.map((sample) => sample.latencyMs);
  return {
    requests: phase.samples.length,
    p50Ms: percentile(latencies, 0.5),
    p95Ms: percentile(latencies, 0.95),
    totalTokens: phase.samples.reduce((total, sample) => total + sample.totalTokens, 0),
    cacheHits: phase.samples.filter((sample) => sample.cache === "hit").length,
    redacted: phase.samples.reduce((total, sample) => total + sample.redacted, 0),
    leaked: phase.samples.filter((sample) => sample.leakedPlaceholder).length,
  };
}

const REQUEST_TIMEOUT_MS = 300_000;
const MAX_ATTEMPTS = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const cause = error instanceof Error ? (error.cause as Error | undefined) : undefined;
  return cause ? `${message} (${cause.message})` : message;
}

async function callChat(
  baseUrl: string,
  model: string,
  prompt: string,
  headers: Record<string, string>,
  maxTokens: number,
  attempt = 1,
): Promise<Sample & { id: string }> {
  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt }],
        // Keeps a run predictable on a small machine: without a cap, a reasoning
        // model can spend minutes on one prompt and swamp the comparison.
        max_tokens: maxTokens,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    // A local model server drops connections now and then under load. Retry the
    // transport failure, never an HTTP error: those are real answers.
    if (attempt < MAX_ATTEMPTS) {
      await sleep(1000 * attempt);
      return callChat(baseUrl, model, prompt, headers, maxTokens, attempt + 1);
    }
    throw new Error(`Request failed after ${MAX_ATTEMPTS} attempts: ${describe(error)}`);
  }

  const latencyMs = Date.now() - started;
  const body = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { total_tokens?: number };
  };
  const content = body.choices?.[0]?.message?.content ?? "";
  const cache = response.headers.get("x-openarc-cache") ?? "n/a";
  return {
    id: "",
    latencyMs,
    // A cache hit spends nothing, even though the replayed body still carries
    // the original usage for clients that expect the field.
    totalTokens: cache === "hit" ? 0 : (body.usage?.total_tokens ?? 0),
    cache,
    redacted: Number(response.headers.get("x-openarc-redacted") ?? 0),
    leakedPlaceholder: /\[\[[A-Z_]+_\d+\]\]/.test(content),
  };
}

async function runPhase(
  name: string,
  baseUrl: string,
  model: string,
  workload: WorkloadPrompt[],
  headers: Record<string, string>,
  maxTokens: number,
): Promise<Phase> {
  const samples: Sample[] = [];
  for (const entry of workload) {
    const sample = await callChat(baseUrl, model, entry.prompt, headers, maxTokens);
    samples.push({ ...sample, id: entry.id });
    process.stdout.write(style.dim(`  ${name}: ${entry.id} ${sample.latencyMs} ms\n`));
  }
  return { name, samples };
}

/**
 * Runs the workload three ways and prints the comparison:
 *   direct  - straight to the model server, no gateway
 *   cold    - through the gateway with the cache bypassed (proxy + redaction cost)
 *   warm    - through the gateway normally (cache hits)
 */
export async function runBench(flags: BenchFlags): Promise<void> {
  const config = loadConfig();
  const model = flags.model ?? "qwen3:8b";
  const workload = flags.file
    ? parseWorkload(readFileSync(flags.file, "utf8"))
    : DEFAULT_WORKLOAD;
  const limited = flags.limit ? workload.slice(0, flags.limit) : workload;
  const upstreamBase = (flags.upstream ?? config.upstreamUrl).replace(/\/+$/, "");
  const maxTokens = flags.maxTokens && flags.maxTokens > 0 ? flags.maxTokens : 256;

  let baseUrl = flags.url;
  let runtime: ReturnType<typeof createRuntime> | undefined;
  let server: ReturnType<typeof createGatewayServer> | undefined;

  if (!baseUrl) {
    runtime = createRuntime({ ...config, database: ":memory:", upstreamUrl: upstreamBase });
    server = createGatewayServer({
      gateway: runtime.gateway,
      ledger: runtime.ledger,
      upstream: runtime.upstream,
      cacheStats: () => runtime!.cacheStore.stats(new Date()),
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}/v1`;
  }

  console.log("");
  console.log(heading(`openarc bench · ${model} · ${limited.length} prompts`));
  console.log(row("upstream", upstreamBase));
  console.log(row("gateway", baseUrl));
  console.log(row("max tokens", String(maxTokens)));
  console.log("");

  try {
    const direct = await runPhase("direct", upstreamBase, model, limited, {}, maxTokens);
    const cold = await runPhase("cold", baseUrl, model, limited, { "x-openarc-no-cache": "1" }, maxTokens);
    const warm = await runPhase("warm", baseUrl, model, limited, {}, maxTokens);

    const summary = {
      model,
      maxTokens,
      prompts: limited.length,
      direct: summarize(direct),
      cold: summarize(cold),
      warm: summarize(warm),
    };
    const speedup =
      summary.warm.p50Ms > 0 ? summary.cold.p50Ms / summary.warm.p50Ms : Number.POSITIVE_INFINITY;
    const tokensAvoided = summary.cold.totalTokens - summary.warm.totalTokens;

    if (flags.json) {
      console.log(JSON.stringify({ ...summary, speedup, tokensAvoided }, null, 2));
    } else {
      console.log("");
      console.log(heading("results"));
      console.log(
        table(
          [
            ["direct", String(summary.direct.requests), `${summary.direct.p50Ms} ms`, `${summary.direct.p95Ms} ms`, String(summary.direct.totalTokens), "—"],
            ["gateway cold", String(summary.cold.requests), `${summary.cold.p50Ms} ms`, `${summary.cold.p95Ms} ms`, String(summary.cold.totalTokens), `${summary.cold.cacheHits} hits`],
            ["gateway warm", String(summary.warm.requests), `${summary.warm.p50Ms} ms`, `${summary.warm.p95Ms} ms`, String(summary.warm.totalTokens), `${summary.warm.cacheHits} hits`],
          ],
          ["phase", "req", "p50", "p95", "tokens", "cache"],
        ),
      );
      console.log("");
      console.log(row("warm hit rate", `${summary.warm.cacheHits}/${summary.warm.requests}`));
      console.log(
        row("p50 speedup", Number.isFinite(speedup) ? `${speedup.toFixed(0)}x on repeat` : "n/a"),
      );
      console.log(row("tokens avoided", String(tokensAvoided)));
      console.log(row("redactions", String(summary.cold.redacted + summary.warm.redacted)));
      console.log(
        row(
          "placeholder leaks",
          String(summary.cold.leaked + summary.warm.leaked),
        ),
      );
      console.log("");
    }

    if (flags.write) {
      const path = join(process.cwd(), "benchmarks", "results", `bench-${Date.now()}.json`);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify({ ...summary, speedup, tokensAvoided }, null, 2)}\n`);
      console.log(style.dim(`  wrote ${path}`));
    }
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    runtime?.close();
  }
}
