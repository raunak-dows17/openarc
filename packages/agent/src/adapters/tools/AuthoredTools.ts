import { readFile, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { AuthoredTool, ToolManifest, ToolResult } from "../../domain/entities";
import { ToolError } from "../../domain/errors";
import type { Tool, ToolContext } from "../../domain/ports/platform";
import { validateToolArguments } from "../../domain/services/ToolArguments";

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const PLACEHOLDER = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;
const SAFE_PATH_VALUE = /^[A-Za-z0-9._/-]+$/;
const MAX_READ_BYTES = 1_000_000;
const PRIVATE_HOST =
  /^(localhost|127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host.startsWith("[") ||
    PRIVATE_HOST.test(host)
  );
}

function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function render(
  template: string,
  args: Record<string, unknown>,
  mode: "url" | "path" | "text",
): string {
  return template.replace(PLACEHOLDER, (_match, rawName: string) => {
    const value = args[rawName];
    if (value === undefined || value === null || value === "") {
      throw new ToolError(`Missing value for "{{${rawName}}}".`);
    }
    const text = stringify(value);
    if (mode === "url") return encodeURIComponent(text);
    if (mode === "path") {
      if (!SAFE_PATH_VALUE.test(text) || text.split("/").includes("..")) {
        throw new ToolError(`"${rawName}" contains unsafe path characters.`);
      }
      return text;
    }
    return text;
  });
}

async function readCapped(response: Response, maxChars: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (text.length <= maxChars) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n… [truncated]` : text;
}

/** Permissions always follow the spec, never a value stored in the file. */
function derivedPermissions(tool: AuthoredTool): AuthoredTool["permissions"] {
  if (tool.spec.kind === "http_get") return ["network"];
  if (tool.spec.kind === "workspace_read") return ["read"];
  return [];
}

function buildManifest(tool: AuthoredTool): ToolManifest {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    parameters: tool.parameters,
    permissions: derivedPermissions(tool),
    timeoutMs: 20_000,
    maxOutputChars: tool.spec.maxChars ?? 4000,
  };
}

async function execute(
  tool: AuthoredTool,
  args: Record<string, unknown>,
  context: ToolContext,
  fetchImpl: FetchLike,
): Promise<string> {
  const maxChars = tool.spec.maxChars ?? 4000;

  if (tool.spec.kind === "template") {
    return render(tool.spec.template ?? "", args, "text");
  }

  if (tool.spec.kind === "workspace_read") {
    const target = render(tool.spec.path ?? "", args, "path");
    const root = resolve(context.workspace);
    const absolute = resolve(root, target);
    const rel = relative(root, absolute);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      throw new ToolError("That path escapes the workspace.");
    }
    const info = await stat(absolute).catch(() => undefined);
    if (!info || !info.isFile()) {
      throw new ToolError(`File not found: ${target}`);
    }
    if (info.size > MAX_READ_BYTES) {
      throw new ToolError(`File is too large (${info.size} bytes).`);
    }
    const content = await readFile(absolute, "utf8");
    return content.length > maxChars ? `${content.slice(0, maxChars)}\n… [truncated]` : content;
  }

  const rendered = render(tool.spec.url ?? "", args, "url");
  let url: URL;
  try {
    url = new URL(rendered);
  } catch {
    throw new ToolError(`"${tool.name}" produced an invalid URL.`);
  }
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(15_000)]);
  const response = await getWithSafeRedirects(url, fetchImpl, signal);
  if (!response.ok) {
    throw new ToolError(`${url.hostname} returned ${response.status}.`);
  }
  const body = await readCapped(response, maxChars);
  return `${response.status} ${url.toString()}\n${body}`;
}

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 3;

function assertPublicHttps(url: URL): void {
  if (url.protocol !== "https:") {
    throw new ToolError("Authored HTTP tools can only use https.");
  }
  if (url.username || url.password) {
    throw new ToolError("Authored HTTP tools cannot send credentials.");
  }
  if (isPrivateHost(url.hostname)) {
    throw new ToolError("Refusing to fetch a private or loopback address.");
  }
}

/**
 * Redirects are validated hop by hop, so a public URL cannot bounce the agent
 * into a private or loopback address.
 */
async function getWithSafeRedirects(
  initial: URL,
  fetchImpl: FetchLike,
  signal: AbortSignal,
): Promise<Response> {
  let url = initial;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    assertPublicHttps(url);
    const response = await fetchImpl(url.toString(), {
      headers: {
        accept: "application/json,text/plain;q=0.9,*/*;q=0.5",
        "user-agent": "openarc (+local agent)",
      },
      redirect: "manual",
      signal,
    });
    if (!REDIRECT_STATUS.has(response.status)) return response;

    const location = response.headers.get("location");
    if (!location) throw new ToolError(`${url.hostname} returned a redirect without a location.`);
    let next: URL;
    try {
      next = new URL(location, url);
    } catch {
      throw new ToolError(`${url.hostname} returned an invalid redirect.`);
    }
    url = next;
  }
  throw new ToolError("Too many redirects.");
}

/**
 * Turns an approved declarative spec into a normal Tool. No generated code is
 * ever evaluated: the only capabilities are a capped HTTPS GET, a workspace
 * read, or placeholder rendering.
 */
export function buildAuthoredTool(
  tool: AuthoredTool,
  options: { fetch?: FetchLike } = {},
): Tool {
  const fetchImpl = options.fetch ?? fetch;
  return {
    manifest: buildManifest(tool),
    parse(input: unknown): unknown {
      return validateToolArguments(tool.parameters, input);
    },
    async execute(input: unknown, context: ToolContext): Promise<ToolResult> {
      const args = validateToolArguments(tool.parameters, input);
      const summary = await execute(tool, args, context, fetchImpl);
      return {
        callId: "",
        name: tool.name,
        ok: true,
        summary,
        durationMs: 0,
      };
    },
  };
}
