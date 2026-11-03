import { ConfigError } from "../../domain/errors";

export type JobAction = "add" | "on" | "off" | "rm" | "run" | "runs";
export type DaemonAction = "start" | "stop" | "status";

export interface CliArgs {
  command:
    | "chat"
    | "doctor"
    | "help"
    | "version"
    | "daemon"
    | "jobs"
    | "job"
    | "telegram";
  model?: string;
  prompt?: string;
  session?: string;
  rate?: "good" | "bad";
  jobAction?: JobAction;
  daemonAction?: DaemonAction;
  name?: string;
  cron?: string;
  pollMs?: number;
  detach?: boolean;
}

const JOB_ACTIONS: JobAction[] = ["add", "on", "off", "rm", "run", "runs"];
const DAEMON_ACTIONS: DaemonAction[] = ["start", "stop", "status"];

function isJobAction(value: string): value is JobAction {
  return (JOB_ACTIONS as string[]).includes(value);
}

function isDaemonAction(value: string): value is DaemonAction {
  return (DAEMON_ACTIONS as string[]).includes(value);
}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { command: "chat" };
  let commandSet = false;
  let index = 0;

  const value = (flag: string): string => {
    const next = argv[index + 1];
    if (!next) throw new ConfigError(`${flag} needs a value.`);
    index += 1;
    return next;
  };

  while (index < argv.length) {
    const arg = argv[index];
    if (!arg) {
      index += 1;
      continue;
    }

    if (arg === "--") {
      const rest = argv.slice(index + 1).join(" ").trim();
      if (args.command === "chat" && rest) args.prompt = rest;
      break;
    }

    if (!arg.startsWith("-")) {
      if (!commandSet) {
        if (arg === "doctor" || arg === "chat") {
          args.command = arg;
          commandSet = true;
          index += 1;
          continue;
        }
        if (arg === "daemon") {
          args.command = "daemon";
          commandSet = true;
          index += 1;
          continue;
        }
        if (arg === "jobs") {
          args.command = "jobs";
          commandSet = true;
          index += 1;
          continue;
        }
        if (arg === "job") {
          args.command = "job";
          commandSet = true;
          index += 1;
          continue;
        }
        if (arg === "telegram") {
          args.command = "telegram";
          commandSet = true;
          index += 1;
          continue;
        }
        // A bare string is treated as a one-shot prompt.
        args.prompt = argv.slice(index).join(" ").trim();
        args.command = "chat";
        break;
      }

      if (args.command === "daemon" && !args.daemonAction) {
        if (isDaemonAction(arg)) {
          args.daemonAction = arg;
          index += 1;
          continue;
        }
        throw new ConfigError(
          `Unknown daemon action: ${arg}.`,
          "Use `openarc daemon [start|stop|status]`.",
        );
      }

      if (args.command === "job") {
        if (!args.jobAction) {
          if (isJobAction(arg)) {
            args.jobAction = arg;
            index += 1;
            continue;
          }
          throw new ConfigError(
            `Unknown job action: ${arg}.`,
            "Use add, on, off, rm, run, or runs.",
          );
        }
        if (!args.name) {
          args.name = arg;
          index += 1;
          continue;
        }
        throw new ConfigError(`Unexpected argument: ${arg}.`, "Quote names that contain spaces.");
      }

      if (args.command === "chat" && !args.prompt) {
        args.prompt = argv.slice(index).join(" ").trim();
        break;
      }
      throw new ConfigError(`Unexpected argument: ${arg}.`, "Run `openarc --help`.");
    }

    if (arg === "-h" || arg === "--help") {
      args.command = "help";
      index += 1;
      continue;
    }
    if (arg === "-v" || arg === "--version") {
      args.command = "version";
      index += 1;
      continue;
    }
    if (arg === "--model" || arg === "-m") {
      args.model = value(arg);
      index += 1;
      continue;
    }
    if (arg === "--rate") {
      const rating = value(arg);
      if (rating !== "good" && rating !== "bad") {
        throw new ConfigError("--rate must be `good` or `bad`.");
      }
      args.rate = rating;
      index += 1;
      continue;
    }
    if (arg === "--session" || arg === "-s") {
      args.session = value(arg);
      index += 1;
      continue;
    }
    if (arg === "-p" || arg === "--print" || arg === "--prompt") {
      args.prompt = value(arg);
      index += 1;
      continue;
    }
    if (arg === "--cron") {
      args.cron = value(arg);
      index += 1;
      continue;
    }
    if (arg === "--name") {
      args.name = value(arg);
      index += 1;
      continue;
    }
    if (arg === "--poll") {
      const raw = value(arg);
      const seconds = Number(raw);
      if (!Number.isFinite(seconds) || seconds <= 0) {
        throw new ConfigError("--poll needs a positive number of seconds.");
      }
      args.pollMs = Math.round(seconds * 1000);
      index += 1;
      continue;
    }
    if (arg === "--detach") {
      args.detach = true;
      index += 1;
      continue;
    }

    throw new ConfigError(`Unknown flag: ${arg}`, "Run `openarc --help`.");
  }

  if (args.command === "job") {
    if (!args.jobAction) {
      throw new ConfigError(
        "`job` needs an action.",
        "Use `openarc job add <name> --cron \"0 9 * * *\" --prompt \"...\"`.",
      );
    }
    if (!args.name) {
      throw new ConfigError(`\`job ${args.jobAction}\` needs a job name.`);
    }
    if (args.jobAction === "add") {
      if (!args.cron) {
        throw new ConfigError(
          "`job add` needs a schedule.",
          "Example: --cron \"0 9 * * 1-5\".",
        );
      }
      if (!args.prompt) {
        throw new ConfigError("`job add` needs a prompt.", "Example: --prompt \"Summarize the news.\"");
      }
    }
  }

  if (args.command === "telegram" && args.detach) {
    throw new ConfigError(
      "`telegram` runs in the foreground.",
      "Run it under launchd, systemd, tmux, or another process manager to keep it alive.",
    );
  }

  return args;
}
