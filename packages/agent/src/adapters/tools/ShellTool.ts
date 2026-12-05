import { z } from "zod";
import type { ShellRunner, Tool } from "../../domain/ports/platform";
import { defineTool } from "./defineTool";

const OUTPUT_CAP = 6000;

export function shellTool(deps: {
  shell: ShellRunner;
  workspaceRoot: string;
  defaultTimeoutMs: number;
}): Tool[] {
  const shellRun = defineTool({
    name: "shell_run",
    title: "Run a shell command",
    description:
      "Run a shell command on the user's machine. It asks for approval first. The working directory is the workspace. " +
      "Use for building, testing, inspecting the system, or running scripts. Never use sudo. Prefer read-only commands. " +
      "Output is truncated; pipe through head/tail for large results.",
    schema: z.object({
      command: z.string().min(1).max(2000).describe("A complete shell command."),
      timeoutMs: z.number().int().min(1000).max(120_000).optional(),
    }),
    permissions: ["shell"],
    timeoutMs: 130_000,
    maxOutputChars: OUTPUT_CAP + 500,
    examples: ['{"command": "ls -la"}', '{"command": "pnpm test 2>&1 | tail -40"}'],
    async execute(input, context) {
      const result = await deps.shell.run(input.command, {
        cwd: deps.workspaceRoot,
        timeoutMs: input.timeoutMs ?? deps.defaultTimeoutMs,
        signal: context.signal,
      });

      const parts = [
        `exit=${result.code ?? "killed"} · ${result.durationMs}ms${result.timedOut ? " · TIMED OUT" : ""}`,
      ];
      if (result.stdout.trim()) parts.push(`stdout:\n${result.stdout.slice(0, OUTPUT_CAP)}`);
      if (result.stderr.trim()) parts.push(`stderr:\n${result.stderr.slice(0, OUTPUT_CAP)}`);
      if (!result.stdout.trim() && !result.stderr.trim()) parts.push("(no output)");
      return { summary: parts.join("\n\n") };
    },
  });

  return [shellRun];
}
