import { z } from "zod";
import type { Permission, ToolManifest } from "../../domain/entities";
import type { Tool, ToolContext } from "../../domain/ports/platform";

export interface ToolDraft {
  summary: string;
  artifactPath?: string;
}

export interface ToolSpec<S extends z.ZodType> {
  name: string;
  title: string;
  description: string;
  schema: S;
  permissions: Permission[];
  timeoutMs?: number;
  maxOutputChars?: number;
  examples?: string[];
  execute: (input: z.output<S>, context: ToolContext) => Promise<ToolDraft>;
}

/**
 * Tools are contracts with a non-deterministic caller. Keep the schema tight,
 * the description explicit about when NOT to use it, and the output small.
 */
export function defineTool<S extends z.ZodType>(spec: ToolSpec<S>): Tool {
  const jsonSchema = z.toJSONSchema(spec.schema, { io: "input" }) as Record<string, unknown>;
  delete jsonSchema["$schema"];

  const manifest: ToolManifest = {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    parameters: jsonSchema,
    permissions: spec.permissions,
    timeoutMs: spec.timeoutMs ?? 20_000,
    maxOutputChars: spec.maxOutputChars ?? 6000,
    ...(spec.examples ? { examples: spec.examples } : {}),
  };

  return {
    manifest,
    parse(input: unknown): unknown {
      return spec.schema.parse(input);
    },
    async execute(input: unknown, context: ToolContext) {
      const draft = await spec.execute(input as z.output<S>, context);
      return {
        callId: "",
        name: spec.name,
        ok: true,
        summary: draft.summary,
        durationMs: 0,
        ...(draft.artifactPath ? { artifactPath: draft.artifactPath } : {}),
      };
    },
  };
}
