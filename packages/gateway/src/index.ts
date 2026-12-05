import { VERSION } from "./version";
import { printHelp, runCache, runRedact, runServe, runStatus, type CliFlags } from "./cli/commands";
import { printError } from "./cli/style";

interface ParsedArgs {
  command: string;
  positional: string[];
  flags: CliFlags;
}

function parseArgs(argv: string[]): ParsedArgs {
  const flags: CliFlags = {};
  const positional: string[] = [];
  let command = "help";

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg) continue;
    if (arg.startsWith("--")) {
      const [name, inline] = arg.slice(2).split("=", 2);
      const value = inline ?? argv[index + 1];
      const consumesNext = inline === undefined;
      if (name === "json") flags.json = true;
      else if (name === "port") flags.port = Number(value);
      else if (name === "host") flags.host = value;
      else if (name === "upstream") flags.upstream = value;
      else if (name === "since") flags.since = value;
      else if (name === "project") flags.project = value;
      if (consumesNext && name !== "json") index += 1;
      continue;
    }
    if (positional.length === 0 && !arg.startsWith("-")) command = arg;
    else positional.push(arg);
  }

  return { command, positional, flags };
}

async function main(): Promise<void> {
  const { command, positional, flags } = parseArgs(process.argv.slice(2));

  switch (command) {
    case "serve":
      await runServe(flags);
      return;
    case "status":
      await runStatus(flags);
      return;
    case "cache":
      await runCache(positional[0], flags);
      return;
    case "redact":
      runRedact(positional.join(" "));
      return;
    case "version":
    case "--version":
      console.log(VERSION);
      return;
    case "help":
    case "--help":
      printHelp();
      return;
    default:
      printError(`Unknown command "${command}".`, "Run `openarc help` to see the commands.");
      process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  const hint = error instanceof Error && "hint" in error ? String(error.hint ?? "") : undefined;
  printError(message, hint || undefined);
  process.exitCode = 1;
});
