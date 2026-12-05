import { z } from "zod";
import type { Tool } from "../../domain/ports/platform";
import type { Workspace } from "../../domain/ports/platform";
import { defineTool } from "./defineTool";

const READ_CAP = 7000;

export function fsTools(deps: { workspace: Workspace }): Tool[] {
  const fsRead = defineTool({
    name: "fs_read",
    title: "Read a file",
    description:
      "Read a UTF-8 text file inside the workspace. Use offset/limit for large files. " +
      "Paths are relative to the workspace root. Do NOT guess file contents; read first.",
    schema: z.object({
      path: z.string().min(1).describe("Path relative to the workspace root."),
      offset: z.number().int().min(1).optional().describe("1-based first line."),
      limit: z.number().int().min(1).max(2000).optional().describe("Number of lines to read."),
    }),
    permissions: ["read"],
    timeoutMs: 10_000,
    examples: ['{"path": "notes.md"}'],
    async execute(input) {
      const content = await deps.workspace.read(input.path, {
        ...(input.offset ? { offset: input.offset } : {}),
        ...(input.limit ? { limit: input.limit } : {}),
      });
      const clipped = content.length > READ_CAP ? `${content.slice(0, READ_CAP)}\n… [truncated]` : content;
      return { summary: `${input.path} (${content.split("\n").length} lines)\n\n${clipped}` };
    },
  });

  const fsWrite = defineTool({
    name: "fs_write",
    title: "Write a file",
    description:
      "Create or overwrite a text file inside the workspace. This asks the user for approval. " +
      "Prefer fs_edit for changing an existing file.",
    schema: z.object({
      path: z.string().min(1),
      content: z.string(),
    }),
    permissions: ["write"],
    timeoutMs: 10_000,
    async execute(input) {
      const result = await deps.workspace.write(input.path, input.content);
      return { summary: `Wrote ${result.bytes} bytes to ${result.path}.` };
    },
  });

  const fsEdit = defineTool({
    name: "fs_edit",
    title: "Edit a file",
    description:
      "Replace exactly one occurrence of oldText with newText inside a workspace file. " +
      "oldText must match exactly, including indentation, and must be unique. Read the file first.",
    schema: z.object({
      path: z.string().min(1),
      oldText: z.string().min(1),
      newText: z.string(),
    }),
    permissions: ["write"],
    timeoutMs: 10_000,
    async execute(input) {
      const result = await deps.workspace.edit(input.path, input.oldText, input.newText);
      return { summary: `Replaced ${result.replacements} occurrence in ${result.path}.` };
    },
  });

  const fsGlob = defineTool({
    name: "fs_glob",
    title: "Find files",
    description:
      "List files in the workspace matching a glob such as '**/*.ts' or 'docs/*.md'. " +
      "Skips node_modules, .git and build output.",
    schema: z.object({
      pattern: z.string().min(1).describe("Glob pattern, e.g. **/*.ts"),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    permissions: ["read"],
    timeoutMs: 15_000,
    maxOutputChars: 4000,
    async execute(input) {
      const files = await deps.workspace.list(input.pattern, input.limit ?? 200);
      if (files.length === 0) return { summary: `No files matched ${input.pattern}.` };
      return { summary: `${files.length} file(s):\n${files.join("\n")}` };
    },
  });

  const fsGrep = defineTool({
    name: "fs_grep",
    title: "Search file contents",
    description:
      "Search the workspace with a regular expression. Returns path:line: text. " +
      "Use this instead of reading whole files when you are looking for a symbol or phrase.",
    schema: z.object({
      pattern: z.string().min(1).describe("JavaScript regular expression, case-insensitive."),
      glob: z.string().optional().describe("Limit to files matching this glob, e.g. **/*.ts"),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    permissions: ["read"],
    timeoutMs: 20_000,
    maxOutputChars: 6000,
    examples: ['{"pattern": "class HandleUserMessage", "glob": "**/*.ts"}'],
    async execute(input) {
      const matches = await deps.workspace.grep(input.pattern, {
        ...(input.glob ? { glob: input.glob } : {}),
        ...(input.limit ? { limit: input.limit } : {}),
      });
      if (matches.length === 0) return { summary: "No matches." };
      return { summary: matches.join("\n") };
    },
  });

  return [fsRead, fsWrite, fsEdit, fsGlob, fsGrep];
}
