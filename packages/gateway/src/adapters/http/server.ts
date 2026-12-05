import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Gateway, GatewayResponse } from "../../application/pipeline";
import { GatewayError, UpstreamError } from "../../domain/errors";
import type { Ledger, UpstreamClient } from "../../domain/ports";
import type { ChatRequest } from "../../domain/types";

const MAX_BODY_BYTES = 8 * 1024 * 1024;

export interface ServerDeps {
  gateway: Gateway;
  ledger: Ledger;
  upstream: UpstreamClient;
  cacheStats: () => Promise<{ entries: number; expired: number; hits: number }>;
}

function errorBody(message: string, type: string, hint?: string): unknown {
  return { error: { message: hint ? `${message} ${hint}` : message, type, param: null, code: type } };
}

async function readJsonBody(request: IncomingMessage): Promise<ChatRequest> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk as Uint8Array);
    size += buffer.byteLength;
    if (size > MAX_BODY_BYTES) throw new GatewayError("Request body is too large.", "BAD_REQUEST", 413);
    chunks.push(buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) throw new GatewayError("Request body is empty.", "BAD_REQUEST", 400);
  try {
    const parsed = JSON.parse(raw) as ChatRequest;
    if (!Array.isArray(parsed.messages)) {
      throw new GatewayError("Request must include a `messages` array.", "BAD_REQUEST", 400);
    }
    return parsed;
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw new GatewayError("Request body is not valid JSON.", "BAD_REQUEST", 400);
  }
}

function collectHeaders(request: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(request.headers)) {
    if (typeof value === "string") headers[key.toLowerCase()] = value;
    else if (Array.isArray(value)) headers[key.toLowerCase()] = value.join(", ");
  }
  return headers;
}

async function writeResponse(response: ServerResponse, result: GatewayResponse): Promise<void> {
  for (const [key, value] of Object.entries(result.headers)) response.setHeader(key, value);
  response.statusCode = result.status;

  if (result.stream) {
    const reader = result.stream.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (response.destroyed) {
          await reader.cancel().catch(() => undefined);
          return;
        }
        response.write(Buffer.from(value));
      }
    } finally {
      if (!response.writableEnded) response.end();
    }
    return;
  }

  response.end(JSON.stringify(result.json ?? {}));
}

function parseSince(value: string | undefined): Date | undefined {
  if (!value || value === "all") return undefined;
  const match = /^(\d+)([mhd])$/.exec(value.trim());
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2];
  const ms = unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000;
  return new Date(Date.now() - amount * ms);
}

/**
 * The OpenAI-compatible surface. Clients point their base URL at this server
 * and keep working: `POST /v1/chat/completions`, `GET /v1/models`, plus
 * `/healthz` and `/status` for the gateway's own telemetry.
 */
export function createGatewayServer(deps: ServerDeps): Server {
  return createServer((request, response) => {
    void handle(deps, request, response).catch((error: unknown) => {
      const status = error instanceof GatewayError ? error.status : 500;
      const type = error instanceof UpstreamError ? "upstream_error" : "gateway_error";
      const message = error instanceof Error ? error.message : String(error);
      const hint = error instanceof GatewayError ? error.hint : undefined;
      if (!response.headersSent) {
        response.statusCode = status;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(errorBody(message, type, hint)));
      } else {
        response.end();
      }
    });
  });
}

async function handle(
  deps: ServerDeps,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const url = new URL(request.url ?? "/", "http://localhost");
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (request.method === "GET" && (path === "/healthz" || path === "/")) {
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        status: "ok",
        upstream: deps.upstream.name,
        baseUrl: deps.upstream.baseUrl,
        local: deps.upstream.local,
      }),
    );
    return;
  }

  if (request.method === "GET" && path === "/status") {
    const since = parseSince(url.searchParams.get("since") ?? "24h");
    const project = url.searchParams.get("project") ?? undefined;
    const summary = await deps.ledger.summary({
      ...(since ? { since } : {}),
      ...(project ? { project } : {}),
    });
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ summary, cache: await deps.cacheStats() }));
    return;
  }

  if (request.method === "GET" && path === "/v1/models") {
    const upstream = await deps.upstream.send({ path: "/models", body: undefined, headers: {} });
    const text = upstream.body ? await new Response(upstream.body).text() : "{}";
    response.statusCode = upstream.status;
    response.setHeader("content-type", "application/json");
    response.end(text);
    return;
  }

  if (request.method === "POST" && (path === "/v1/chat/completions" || path === "/chat/completions")) {
    const body = await readJsonBody(request);
    const headers = collectHeaders(request);
    const controller = new AbortController();
    request.on("aborted", () => controller.abort());
    response.on("close", () => {
      if (!response.writableEnded) controller.abort();
    });

    const result = await deps.gateway.handle({
      request: body,
      project: headers["x-openarc-project"]?.trim() || "default",
      headers,
      signal: controller.signal,
    });
    await writeResponse(response, result);
    return;
  }

  response.statusCode = 404;
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(errorBody(`No route for ${request.method} ${path}.`, "not_found")));
}
