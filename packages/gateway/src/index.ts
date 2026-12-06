import { VERSION } from "./version";
import { runBench } from "./bench/run";
import { parseArgs } from "./cli/args";
import { printHelp, runCache, runRedact, runServe, runStatus } from "./cli/commands";
import { printError } from "./cli/style";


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
    case "bench":
      await runBench(flags);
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
  const cause = error instanceof Error ? (error.cause as Error | undefined) : undefined;
  const hint = error instanceof Error && "hint" in error ? String(error.hint ?? "") : undefined;
  printError(cause ? `${message} (${cause.message})` : message, hint || undefined);
  process.exitCode = 1;
});
