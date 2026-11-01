import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Memory } from "../../domain/entities";
import type { Embedder } from "../../domain/ports/chat";
import type { MemoryStore } from "../../domain/ports/memory";
import type { Clock, Tool } from "../../domain/ports/platform";
import { defineTool } from "./defineTool";

function format(memory: Memory): string {
  const date = memory.createdAt.toISOString().slice(0, 10);
  return `- (${memory.kind} · ${date}${memory.sourceUrl ? ` · ${memory.sourceUrl}` : ""}) ${memory.content.replace(/\s+/g, " ").slice(0, 400)}`;
}

export function memoryTools(deps: {
  memory: MemoryStore;
  embedder: Embedder | null;
  clock: Clock;
}): Tool[] {
  const remember = defineTool({
    name: "memory_remember",
    title: "Remember a durable fact",
    description:
      "Save something worth keeping across sessions: a user preference, a project fact, a decision, or a lesson. " +
      "Do NOT save small talk, transient tool output, or secrets/passwords. Keep it to one self-contained sentence.",
    schema: z.object({
      content: z.string().min(3).max(2000).describe("The fact, written so it makes sense months later."),
      kind: z
        .enum(["fact", "preference", "insight", "procedure"])
        .optional()
        .describe("Default: fact."),
    }),
    permissions: ["memory"],
    timeoutMs: 15_000,
    examples: ['{"content": "The user runs openarc on a 16 GB M4 Mac and prefers qwen3:8b.", "kind": "preference"}'],
    async execute(input, context) {
      let embedding: Float32Array | undefined;
      if (deps.embedder) {
        try {
          const [vector] = await deps.embedder.embed([input.content]);
          embedding = vector;
        } catch {
          embedding = undefined;
        }
      }
      await deps.memory.save({
        id: randomUUID(),
        kind: input.kind ?? "fact",
        content: input.content,
        importance: input.kind === "preference" ? 0.8 : 0.65,
        confidence: 0.85,
        createdAt: deps.clock.now(),
        useCount: 0,
        ...(embedding ? { embedding } : {}),
      });
      return { summary: `Remembered (${input.kind ?? "fact"}): ${input.content}` };
    },
  });

  const recall = defineTool({
    name: "memory_recall",
    title: "Recall from memory",
    description:
      "Search the agent's own long-term memory for relevant facts, preferences and past episodes. " +
      "Use when the user references something from before. Returns the closest matches.",
    schema: z.object({
      query: z.string().min(2).max(500),
      limit: z.number().int().min(1).max(20).optional(),
    }),
    permissions: ["memory"],
    timeoutMs: 15_000,
    async execute(input) {
      const limit = input.limit ?? 8;
      const text = await deps.memory.searchByText(input.query, limit);
      let vector: Memory[] = [];
      if (deps.embedder) {
        try {
          const [embedding] = await deps.embedder.embed([input.query]);
          if (embedding) vector = await deps.memory.searchByVector(embedding, limit);
        } catch {
          vector = [];
        }
      }
      const seen = new Set<string>();
      const merged = [...vector, ...text].filter((memory) => {
        if (seen.has(memory.id)) return false;
        seen.add(memory.id);
        return true;
      });
      if (merged.length === 0) return { summary: "Nothing relevant in memory." };
      return { summary: `Memory matches:\n${merged.slice(0, limit).map(format).join("\n")}` };
    },
  });

  return [remember, recall];
}
