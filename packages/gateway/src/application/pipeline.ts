import { BudgetExceededError } from "../domain/errors";
import { estimateCost } from "../domain/pricing";
import { promptKey } from "../domain/prompt";
import type { Clock, Ledger, UpstreamClient } from "../domain/ports";
import { PlaceholderRestorer, Redactor } from "../domain/redaction";
import type { CacheKind, ChatRequest, LedgerEntry, TokenUsage } from "../domain/types";
import type { BudgetGuard } from "./budget";
import type { SemanticCache } from "./cache";
import { redactRequest } from "./redactRequest";
import { SSE_DONE, encodeSse, readSse, replayStream } from "./sse";

export interface GatewayInput {
  request: ChatRequest;
  project: string;
  headers: Record<string, string>;
  signal?: AbortSignal;
}

export interface GatewayMeta {
  requestId: string;
  cacheKind: CacheKind;
  cacheReason: string;
  redacted: number;
  latencyMs: number;
}

export interface GatewayResponse {
  status: number;
  headers: Record<string, string>;
  json?: unknown;
  stream?: ReadableStream<Uint8Array>;
  meta: GatewayMeta;
}

export interface GatewayOptions {
  redact: boolean;
  cacheEnabled: boolean;
}

export interface GatewayDeps {
  upstream: UpstreamClient;
  ledger: Ledger;
  cache: SemanticCache;
  budget: BudgetGuard;
  redactor: Redactor;
  clock: Clock;
  options: GatewayOptions;
}

interface CompletionShape {
  id?: string;
  created?: number;
  model?: string;
  choices?: Array<{
    index?: number;
    delta?: { content?: string | null; [key: string]: unknown };
    message?: { content?: string | null; [key: string]: unknown };
    finish_reason?: string | null;
  }>;
  usage?: Record<string, unknown>;
  [key: string]: unknown;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function normalizeUsage(raw: Record<string, unknown> | undefined, fallback: TokenUsage): TokenUsage {
  const promptTokens = Number(raw?.["prompt_tokens"] ?? raw?.["prompt_eval_count"]);
  const completionTokens = Number(raw?.["completion_tokens"] ?? raw?.["eval_count"]);
  const totalTokens = Number(raw?.["total_tokens"]);
  if (Number.isFinite(promptTokens) && Number.isFinite(completionTokens)) {
    return {
      promptTokens,
      completionTokens,
      totalTokens: Number.isFinite(totalTokens)
        ? totalTokens
        : promptTokens + completionTokens,
    };
  }
  return fallback;
}

function openAiError(message: string, type: string, hint?: string): unknown {
  return {
    error: {
      message: hint ? `${message} ${hint}` : message,
      type,
      param: null,
      code: type,
    },
  };
}

function headerFlag(headers: Record<string, string>, name: string): boolean {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return value === "1" || value === "true";
}

/**
 * Fields that can carry model prose. Reasoning traces are restored too, so a
 * client never sees a placeholder in a field it asked for.
 */
const RESTORABLE_FIELDS = ["content", "reasoning", "reasoning_content"] as const;

/**
 * The request pipeline: budget -> cache -> redact -> upstream -> restore -> ledger.
 *
 * Cache lookup happens before redaction so a hit costs no redaction work and
 * never touches the network. Ledger and cache writes are fire-and-forget: a
 * storage failure must not break the client's answer.
 */
export class Gateway {
  constructor(private readonly deps: GatewayDeps) {}

  async handle(input: GatewayInput): Promise<GatewayResponse> {
    const started = Date.now();
    const requestId = crypto.randomUUID();
    const { request, project } = input;
    const baseHeaders = {
      "x-openarc-request-id": requestId,
      "x-openarc-project": project,
    };

    try {
      await this.deps.budget.check(project);
    } catch (error) {
      if (!(error instanceof BudgetExceededError)) throw error;
      await this.record({
        project,
        model: request.model,
        cacheHit: false,
        cacheKind: "none",
        redacted: 0,
        status: 429,
        latencyMs: Date.now() - started,
        error: error.message,
      });
      return {
        status: 429,
        headers: { ...baseHeaders, "content-type": "application/json", "x-openarc-cache": "miss" },
        json: openAiError(error.message, "budget_exceeded", error.hint),
        meta: {
          requestId,
          cacheKind: "none",
          cacheReason: "budget exceeded",
          redacted: 0,
          latencyMs: Date.now() - started,
        },
      };
    }

    const bypassCache = headerFlag(input.headers, "x-openarc-no-cache");
    const decision = bypassCache
      ? { reason: "bypassed by header" }
      : await this.deps.cache.lookup(request);

    if (decision.match) {
      return this.serveFromCache({
        input,
        requestId,
        started,
        match: decision.match,
        reason: decision.reason,
        baseHeaders,
      });
    }

    const redaction = this.deps.options.redact
      ? redactRequest(request, this.deps.redactor)
      : { request, map: new Map<string, string>(), count: 0, kinds: {} };

    const upstreamResponse = await this.deps.upstream.send({
      path: "/chat/completions",
      body: redaction.request,
      headers: input.headers,
      ...(input.signal ? { signal: input.signal } : {}),
    });

    const meta: GatewayMeta = {
      requestId,
      cacheKind: "none",
      cacheReason: decision.reason,
      redacted: redaction.count,
      latencyMs: Date.now() - started,
    };
    const headers = {
      ...baseHeaders,
      "x-openarc-cache": "miss",
      "x-openarc-cache-reason": decision.reason,
      "x-openarc-redacted": String(redaction.count),
    };

    if (upstreamResponse.status >= 400) {
      return this.passThroughError({
        input,
        requestId,
        started,
        status: upstreamResponse.status,
        body: upstreamResponse.body,
        headers: { ...headers, "content-type": "application/json" },
        meta,
      });
    }

    if (request.stream === true && upstreamResponse.body) {
      return {
        status: upstreamResponse.status,
        headers: { ...headers, "content-type": "text/event-stream", "cache-control": "no-cache" },
        stream: this.transformStream({
          body: upstreamResponse.body,
          map: redaction.map,
          redacted: redaction.count,
          request,
          project,
          requestId,
          started,
        }),
        meta,
      };
    }

    return this.serveJson({
      input,
      requestId,
      started,
      body: upstreamResponse.body,
      status: upstreamResponse.status,
      headers: { ...headers, "content-type": "application/json" },
      meta,
      map: redaction.map,
      redacted: redaction.count,
    });
  }

  private async serveFromCache(args: {
    input: GatewayInput;
    requestId: string;
    started: number;
    match: NonNullable<Awaited<ReturnType<SemanticCache["lookup"]>>["match"]>;
    reason: string;
    baseHeaders: Record<string, string>;
  }): Promise<GatewayResponse> {
    const { input, match, requestId, started } = args;
    const entry = match.entry;
    await this.deps.cache.touch(entry.id);

    // Deliberately priced as a paid API call: this is "what the cached answer
    // would have cost you elsewhere", not a claim about local compute.
    const avoided = estimateCost(entry.usage, entry.model, false);
    const latencyMs = Date.now() - started;
    await this.record({
      project: input.project,
      model: entry.model,
      cacheHit: true,
      cacheKind: match.kind,
      redacted: 0,
      status: 200,
      latencyMs,
      tokensAvoided: entry.usage.totalTokens,
      costAvoidedUsd: avoided.usd,
      costKnown: avoided.known,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    });

    const headers = {
      ...args.baseHeaders,
      "x-openarc-cache": "hit",
      "x-openarc-cache-kind": match.kind,
      "x-openarc-cache-similarity": match.similarity.toFixed(4),
      "x-openarc-latency-ms": String(latencyMs),
    };
    const meta: GatewayMeta = {
      requestId,
      cacheKind: match.kind,
      cacheReason: args.reason,
      redacted: 0,
      latencyMs,
    };

    if (input.request.stream === true) {
      return {
        status: 200,
        headers: { ...headers, "content-type": "text/event-stream", "cache-control": "no-cache" },
        stream: replayStream(
          entry.model,
          entry.response,
          entry.usage,
          `cache-${entry.id.slice(0, 12)}`,
          Math.floor(entry.createdAt.getTime() / 1000),
        ),
        meta,
      };
    }

    return {
      status: 200,
      headers: { ...headers, "content-type": "application/json" },
      json: {
        id: `cache-${entry.id.slice(0, 12)}`,
        object: "chat.completion",
        created: Math.floor(entry.createdAt.getTime() / 1000),
        model: entry.model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: entry.response },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: entry.usage.promptTokens,
          completion_tokens: entry.usage.completionTokens,
          total_tokens: entry.usage.totalTokens,
        },
        openarc: { cache: match.kind, similarity: match.similarity },
      },
      meta,
    };
  }

  private async serveJson(args: {
    input: GatewayInput;
    requestId: string;
    started: number;
    body: ReadableStream<Uint8Array> | null;
    status: number;
    headers: Record<string, string>;
    meta: GatewayMeta;
    map: Map<string, string>;
    redacted: number;
  }): Promise<GatewayResponse> {
    const raw = args.body ? await new Response(args.body).text() : "{}";
    let parsed: CompletionShape;
    try {
      parsed = JSON.parse(raw) as CompletionShape;
    } catch {
      return {
        status: 502,
        headers: args.headers,
        json: openAiError("Upstream returned a body that is not JSON.", "upstream_error"),
        meta: args.meta,
      };
    }

    const restorer = new PlaceholderRestorer(args.map);
    let text = "";
    for (const choice of parsed.choices ?? []) {
      const message = choice.message;
      if (!message) continue;
      for (const field of RESTORABLE_FIELDS) {
        const value = message[field];
        if (typeof value !== "string") continue;
        const restored = restorer.push(value) + restorer.flush();
        message[field] = restored;
        if (field === "content") text += restored;
      }
    }

    const usage = normalizeUsage(parsed.usage, {
      promptTokens: estimateTokens(promptKey(args.input.request)),
      completionTokens: estimateTokens(text),
      totalTokens: 0,
    });
    usage.totalTokens = usage.promptTokens + usage.completionTokens;

    await this.finish({
      request: args.input.request,
      project: args.input.project,
      text,
      usage,
      status: args.status,
      started: args.started,
      redacted: args.redacted,
    });

    return {
      status: args.status,
      headers: { ...args.headers, "x-openarc-latency-ms": String(Date.now() - args.started) },
      json: parsed,
      meta: args.meta,
    };
  }

  private transformStream(args: {
    body: ReadableStream<Uint8Array>;
    map: Map<string, string>;
    redacted: number;
    request: ChatRequest;
    project: string;
    requestId: string;
    started: number;
  }): ReadableStream<Uint8Array> {
    const deps = this.deps;
    // One restorer per field: a placeholder split across deltas must not mix
    // with a different field's pending text.
    const restorers = new Map<string, PlaceholderRestorer>();
    const restorerFor = (field: string) => {
      const existing = restorers.get(field);
      if (existing) return existing;
      const created = new PlaceholderRestorer(args.map);
      restorers.set(field, created);
      return created;
    };
    let text = "";
    let usage: TokenUsage | undefined;
    let frameId = args.requestId;
    let created = Math.floor(Date.now() / 1000);
    let model = args.request.model;

    return new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const frame of readSse(args.body)) {
            if (frame.data === SSE_DONE) {
              controller.enqueue(encodeSse(SSE_DONE));
              continue;
            }
            let parsed: CompletionShape;
            try {
              parsed = JSON.parse(frame.data) as CompletionShape;
            } catch {
              controller.enqueue(encodeSse(frame.data));
              continue;
            }
            if (typeof parsed.id === "string") frameId = parsed.id;
            if (typeof parsed.created === "number") created = parsed.created;
            if (typeof parsed.model === "string") model = parsed.model;
            if (parsed.usage) usage = normalizeUsage(parsed.usage, {
              promptTokens: 0,
              completionTokens: 0,
              totalTokens: 0,
            });

            for (const choice of parsed.choices ?? []) {
              const delta = choice.delta;
              if (!delta) continue;
              for (const field of RESTORABLE_FIELDS) {
                const value = delta[field];
                if (typeof value !== "string") continue;
                const restored = restorerFor(field).push(value);
                delta[field] = restored;
                if (field === "content") text += restored;
              }
            }
            controller.enqueue(encodeSse(JSON.stringify(parsed)));
          }

          const tail = restorerFor("content").flush();
          if (tail) {
            text += tail;
            controller.enqueue(
              encodeSse(
                JSON.stringify({
                  id: frameId,
                  object: "chat.completion.chunk",
                  created,
                  model,
                  choices: [{ index: 0, delta: { content: tail }, finish_reason: null }],
                }),
              ),
            );
          }
          const estimated: TokenUsage = {
            promptTokens: estimateTokens(promptKey(args.request)),
            completionTokens: estimateTokens(text),
            totalTokens: 0,
          };
          estimated.totalTokens = estimated.promptTokens + estimated.completionTokens;
          const finalUsage = usage && usage.totalTokens > 0 ? usage : estimated;

          // Persist before closing the stream: a client that waits for EOF can
          // then rely on the ledger and cache already containing this turn.
          await deps.ledger
            .record(
              buildEntry({
                project: args.project,
                model,
                upstream: deps.upstream.name,
                local: deps.upstream.local,
                cacheHit: false,
                cacheKind: "none",
                usage: finalUsage,
                latencyMs: Date.now() - args.started,
                redacted: args.redacted,
                status: 200,
              }),
            )
            .catch(() => undefined);
          await deps.cache.store(args.request, text, finalUsage).catch(() => false);
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    });
  }

  private async passThroughError(args: {
    input: GatewayInput;
    requestId: string;
    started: number;
    status: number;
    body: ReadableStream<Uint8Array> | null;
    headers: Record<string, string>;
    meta: GatewayMeta;
  }): Promise<GatewayResponse> {
    const raw = args.body ? await new Response(args.body).text() : "";
    let json: unknown;
    try {
      json = raw ? JSON.parse(raw) : openAiError("Upstream request failed.", "upstream_error");
    } catch {
      json = openAiError(raw.slice(0, 500) || "Upstream request failed.", "upstream_error");
    }

    await this.record({
      project: args.input.project,
      model: args.input.request.model,
      cacheHit: false,
      cacheKind: "none",
      redacted: args.meta.redacted,
      status: args.status,
      latencyMs: Date.now() - args.started,
      error: `upstream ${args.status}`,
    });

    return { status: args.status, headers: args.headers, json, meta: args.meta };
  }

  private async finish(args: {
    request: ChatRequest;
    project: string;
    text: string;
    usage: TokenUsage;
    status: number;
    started: number;
    redacted: number;
  }): Promise<void> {
    await this.record({
      project: args.project,
      model: args.request.model,
      cacheHit: false,
      cacheKind: "none",
      redacted: args.redacted,
      status: args.status,
      latencyMs: Date.now() - args.started,
      usage: args.usage,
    });
    await this.deps.cache.store(args.request, args.text, args.usage).catch(() => false);
  }

  private async record(args: {
    project: string;
    model: string;
    cacheHit: boolean;
    cacheKind: CacheKind;
    redacted: number;
    status: number;
    latencyMs: number;
    usage?: TokenUsage;
    tokensAvoided?: number;
    costAvoidedUsd?: number;
    costKnown?: boolean;
    error?: string;
  }): Promise<void> {
    const usage = args.usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    const entry = buildEntry({
      project: args.project,
      model: args.model,
      upstream: this.deps.upstream.name,
      local: this.deps.upstream.local,
      cacheHit: args.cacheHit,
      cacheKind: args.cacheKind,
      usage,
      latencyMs: args.latencyMs,
      redacted: args.redacted,
      status: args.status,
      ...(args.tokensAvoided !== undefined ? { tokensAvoided: args.tokensAvoided } : {}),
      ...(args.costAvoidedUsd !== undefined ? { costAvoidedUsd: args.costAvoidedUsd } : {}),
      ...(args.costKnown !== undefined ? { costKnown: args.costKnown } : {}),
      ...(args.error ? { error: args.error } : {}),
    });
    await this.deps.ledger.record(entry).catch(() => undefined);
  }
}

function buildEntry(args: {
  project: string;
  model: string;
  upstream: string;
  local: boolean;
  cacheHit: boolean;
  cacheKind: CacheKind;
  usage: TokenUsage;
  latencyMs: number;
  redacted: number;
  status: number;
  tokensAvoided?: number;
  costAvoidedUsd?: number;
  costKnown?: boolean;
  error?: string;
}): LedgerEntry {
  const cost = estimateCost(args.usage, args.model, args.local);
  return {
    id: crypto.randomUUID(),
    project: args.project,
    model: args.model,
    upstream: args.upstream,
    cacheHit: args.cacheHit,
    cacheKind: args.cacheKind,
    promptTokens: args.usage.promptTokens,
    completionTokens: args.usage.completionTokens,
    totalTokens: args.usage.totalTokens,
    tokensAvoided: args.tokensAvoided ?? 0,
    latencyMs: args.latencyMs,
    redactedCount: args.redacted,
    estimatedCostUsd: cost.usd,
    estimatedCostAvoidedUsd: args.costAvoidedUsd ?? 0,
    costKnown: args.costKnown ?? cost.known,
    status: args.status,
    ...(args.error ? { error: args.error } : {}),
    createdAt: new Date(),
  };
}
