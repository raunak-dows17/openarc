import { randomUUID } from "node:crypto";
import type { ToolCall, ToolManifest, ToolResult } from "../../domain/entities";
import { ToolError, toMessage } from "../../domain/errors";
import type { Tool, Toolbox, ToolContext } from "../../domain/ports/platform";

export class InMemoryToolbox implements Toolbox {
  private readonly tools = new Map<string, Tool>();

  register(tool: Tool): void {
    if (this.tools.has(tool.manifest.name)) {
      throw new ToolError(`Tool already registered: ${tool.manifest.name}`);
    }
    this.tools.set(tool.manifest.name, tool);
  }

  list(): ToolManifest[] {
    return [...this.tools.values()].map((tool) => tool.manifest);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  unregister(name: string): boolean {
    return this.tools.delete(name);
  }

  async run(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const tool = this.get(call.name);
    if (!tool) {
      throw new ToolError(`Unknown tool: ${call.name}`, `Available: ${[...this.tools.keys()].join(", ")}`);
    }

    let input: unknown;
    try {
      input = tool.parse(call.args);
    } catch (error) {
      return {
        callId: call.id || randomUUID(),
        name: call.name,
        ok: false,
        summary: `Invalid arguments for ${call.name}: ${toMessage(error)}`,
        error: toMessage(error),
        durationMs: 0,
      };
    }

    const timeout = AbortSignal.timeout(tool.manifest.timeoutMs);
    const signal = AbortSignal.any([context.signal, timeout]);
    const started = performance.now();
    try {
      const result = await tool.execute(input, { ...context, signal });
      const truncated = result.summary.length > tool.manifest.maxOutputChars;
      return {
        ...result,
        callId: call.id,
        name: call.name,
        durationMs: Math.round(performance.now() - started),
        summary: truncated
          ? `${result.summary.slice(0, tool.manifest.maxOutputChars)}\n… [output truncated]`
          : result.summary,
        truncated,
      };
    } catch (error) {
      if (signal.aborted) {
        return {
          callId: call.id,
          name: call.name,
          ok: false,
          summary: `${call.name} timed out after ${tool.manifest.timeoutMs}ms`,
          error: "timeout",
          durationMs: Math.round(performance.now() - started),
        };
      }
      return {
        callId: call.id,
        name: call.name,
        ok: false,
        summary: `${call.name} failed: ${toMessage(error)}`,
        error: toMessage(error),
        durationMs: Math.round(performance.now() - started),
      };
    }
  }
}
