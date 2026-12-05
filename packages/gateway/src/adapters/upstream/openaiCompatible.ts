import { UpstreamError } from "../../domain/errors";
import type { UpstreamClient, UpstreamRequest, UpstreamResponse } from "../../domain/ports";

export interface OpenAiCompatibleOptions {
  baseUrl: string;
  apiKey?: string;
  name?: string;
  timeoutMs?: number;
  /** Extra attempts after a transport failure. Default 1. */
  retries?: number;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0", "[::1]"]);

export function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return LOCAL_HOSTS.has(host) || host.endsWith(".local");
  } catch {
    return false;
  }
}

/**
 * Forwards to anything that speaks the OpenAI API: Ollama (`/v1`), OpenAI,
 * OpenRouter, vLLM, llama.cpp's server. The gateway only rewrites the body it
 * was given, so unknown fields and tool calls survive the round trip.
 */
export class OpenAiCompatibleUpstream implements UpstreamClient {
  readonly name: string;
  readonly baseUrl: string;
  readonly local: boolean;

  constructor(private readonly options: OpenAiCompatibleOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.local = isLocalBaseUrl(this.baseUrl);
    this.name = options.name ?? (this.local ? "ollama" : new URL(this.baseUrl).hostname);
  }

  async send(request: UpstreamRequest): Promise<UpstreamResponse> {
    const url = `${this.baseUrl}${request.path}`;
    const headers: Record<string, string> = { accept: "application/json" };
    if (request.body) headers["content-type"] = "application/json";
    if (this.options.apiKey) headers["authorization"] = `Bearer ${this.options.apiKey}`;

    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 600_000);
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
    const attempts = Math.max(1, (this.options.retries ?? 1) + 1);

    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await fetch(url, {
          method: request.body ? "POST" : "GET",
          headers,
          ...(request.body ? { body: JSON.stringify(request.body) } : {}),
          signal,
        });
        const responseHeaders: Record<string, string> = {};
        for (const [key, value] of response.headers) responseHeaders[key.toLowerCase()] = value;
        return { status: response.status, headers: responseHeaders, body: response.body };
      } catch (error) {
        lastError = error;
        // A client cancellation is final; a dropped socket is worth one more try.
        if (request.signal?.aborted || attempt === attempts) break;
        await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
      }
    }

    throw new UpstreamError(
      `Could not reach the model server at ${this.baseUrl}.`,
      502,
      "Start it with `ollama serve`, or set OPENARC_UPSTREAM_URL.",
      { cause: lastError },
    );
  }
}
