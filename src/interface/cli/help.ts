import { OpenArcError } from "../../domain/errors";
import { VERSION } from "../../version";
import { style } from "./style";

export function printHelp(): void {
  console.log(
    [
      `${style.bold("openarc")} ${style.dim(VERSION)} — local-first AI agent · Ollama by default`,
      "",
      style.bold("usage"),
      "  openarc                        start the TUI",
      "  openarc -p \"question\"          one-shot answer (stdout, scriptable)",
      "  openarc --rate good -s <id>    rate the last turn in a session",
      "  openarc doctor                 diagnose the model, RAM, search, memory",
      "  openarc logo                   show the OpenArc reactor mark",
      "",
      style.bold("jobs"),
      "  openarc jobs                   list scheduled jobs",
      "  openarc job add <name> --cron \"0 9 * * 1-5\" --prompt \"...\"",
      "  openarc job on|off|rm|run <name>",
      "  openarc job runs <name>        recent runs and their output",
      "",
      style.bold("capabilities"),
      "  openarc skills                 list approved and pending skills",
      "  openarc skill approve|reject|on|off|rm <name>",
      "  openarc tools                  list approved and pending authored tools",
      "  openarc tool approve|reject|on|off|rm <name>",
      "  openarc author                 draft one skill or tool now",
      "",
      style.bold("daemon"),
      "  openarc daemon                 run the scheduler in the foreground",
      "  openarc daemon --detach        run it in the background",
      "  openarc daemon status          is it running?",
      "  openarc daemon stop            stop the background scheduler",
      "",
      style.bold("telegram"),
      "  openarc telegram               long-poll the Telegram bot (config.toml)",
      "",
      style.bold("options"),
      "  -m, --model <name>             use a specific installed or cloud model",
      "  -s, --session <id>             continue a session",
      "      --rate <good|bad>          rate the last turn (uses -s if given)",
      "      --cron <expr>              five-field cron schedule (local time)",
      "      --prompt <text>            prompt for `job add`",
      "      --poll <seconds>           daemon poll interval (default 30)",
      "      --detach                   background the daemon",
      "  -h, --help                     this text",
      "  -v, --version                  version",
      "",
      style.bold("TUI keys"),
      "  ctrl+k                         open the command palette",
      "  ctrl+g                         open searchable help",
      "  esc                            cancel a turn, close a panel, or clear input",
      "  ↑ / ↓                          command history",
      "",
      style.bold("first run"),
      "  ollama serve",
      "  ollama pull qwen3:8b",
      `  ollama pull nomic-embed-text   ${style.dim("(optional, enables vector memory)")}`,
      "",
      style.dim(`config: ~/.openarc/config.toml · data: ~/.openarc/openarc.db`),
    ].join("\n"),
  );
}

export function printError(error: unknown): void {
  if (error instanceof OpenArcError) {
    console.error(`${style.red("error")} ${error.message}`);
    if (error.hint) console.error(`${style.dim("hint ")}${error.hint}`);
    return;
  }
  if (error instanceof Error) {
    console.error(`${style.red("error")} ${error.message}`);
    return;
  }
  console.error(`${style.red("error")} ${String(error)}`);
}
