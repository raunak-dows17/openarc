import { ConfigError } from "../../domain/errors";

export interface CliArgs {
  command: "chat" | "doctor" | "help" | "version";
  model?: string;
  prompt?: string;
  session?: string;
  rate?: "good" | "bad";
}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { command: "chat" };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg) continue;

    if (arg === "doctor" || arg === "chat") {
      args.command = arg;
      continue;
    }
    if (arg === "-h" || arg === "--help" || arg === "help") {
      args.command = "help";
      continue;
    }
    if (arg === "-v" || arg === "--version") {
      args.command = "version";
      continue;
    }
    if (arg === "--model" || arg === "-m") {
      const value = argv[index + 1];
      if (!value) throw new ConfigError("--model needs a model name.");
      args.model = value;
      index += 1;
      continue;
    }
    if (arg === "--rate") {
      const value = argv[index + 1];
      if (value !== "good" && value !== "bad") {
        throw new ConfigError("--rate must be `good` or `bad`.");
      }
      args.rate = value;
      index += 1;
      continue;
    }
    if (arg === "--session" || arg === "-s") {
      const value = argv[index + 1];
      if (!value) throw new ConfigError("--session needs an id.");
      args.session = value;
      index += 1;
      continue;
    }
    if (arg === "-p" || arg === "--print") {
      const value = argv[index + 1];
      if (!value) throw new ConfigError("--print needs a prompt.");
      args.prompt = value;
      args.command = "chat";
      index += 1;
      continue;
    }
    if (arg === "--") {
      const rest = argv.slice(index + 1).join(" ").trim();
      if (rest) args.prompt = rest;
      break;
    }
    if (arg.startsWith("-")) {
      throw new ConfigError(`Unknown flag: ${arg}`, "Run `openarc --help`.");
    }
    // A bare string is treated as a one-shot prompt.
    args.prompt = argv.slice(index).join(" ").trim();
    args.command = "chat";
    break;
  }

  return args;
}
