import { OpenArcError } from "../../domain/errors";
import { VERSION } from "../../version";
import { style } from "./style";

export function printHelp(): void {
  console.log(
    [
      `${style.bold("openarc")} ${style.dim(VERSION)} — local-first agent on Ollama`,
      "",
      style.bold("usage"),
      "  openarc                        start the TUI",
      "  openarc -p \"question\"          one-shot answer (stdout, scriptable)",
      "  openarc --rate good -s <id>    rate the last turn in a session",
      "  openarc doctor                 diagnose Ollama, RAM, search, memory",
      "",
      style.bold("options"),
      "  -m, --model <name>             use a specific Ollama model",
      "  -s, --session <id>             continue a session",
      "      --rate <good|bad>          rate the last turn (uses -s if given)",
      "  -h, --help                     this text",
      "  -v, --version                  version",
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
