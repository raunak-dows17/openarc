import type { CliFlags } from "./commands";

export interface ParsedArgs {
  command: string;
  positional: string[];
  flags: CliFlags & {
    model?: string;
    file?: string;
    url?: string;
    upstream?: string;
    limit?: number;
    maxTokens?: number;
    reasoningEffort?: string;
    write?: boolean;
  };
}

/** Flags that take no value. Everything else consumes the next argument. */
const BOOLEAN_FLAGS = new Set(["json", "write"]);

export function parseArgs(argv: string[]): ParsedArgs {
  const flags: ParsedArgs["flags"] = {};
  const positional: string[] = [];
  let command = "help";
  let commandSet = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg) continue;
    if (arg.startsWith("--")) {
      const [name, inline] = arg.slice(2).split("=", 2);
      const value = inline ?? argv[index + 1];
      const consumesNext = inline === undefined && !BOOLEAN_FLAGS.has(name ?? "");
      if (name === "json") flags.json = true;
      else if (name === "write") flags.write = true;
      else if (name === "port") flags.port = Number(value);
      else if (name === "limit") flags.limit = Number(value);
      else if (name === "max-tokens") flags.maxTokens = Number(value);
      else if (name === "reasoning-effort") flags.reasoningEffort = value;
      else if (name === "host") flags.host = value;
      else if (name === "upstream") flags.upstream = value;
      else if (name === "since") flags.since = value;
      else if (name === "project") flags.project = value;
      else if (name === "model") flags.model = value;
      else if (name === "file") flags.file = value;
      else if (name === "url") flags.url = value;
      if (consumesNext) index += 1;
      continue;
    }
    if (!commandSet && !arg.startsWith("-")) {
      command = arg;
      commandSet = true;
    } else {
      positional.push(arg);
    }
  }

  return { command, positional, flags };
}
