import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { OpenArc } from "../../composition/container";
import type { Job } from "../../domain/entities";
import { ConfigError } from "../../domain/errors";
import { openArcHome } from "../../adapters/config/TomlConfig";
import { style } from "./style";

const DEFAULT_POLL_MS = 30_000;
const BIN_DIR = fileURLToPath(new URL("../../..", import.meta.url));
const ENTRY = join(BIN_DIR, "src", "index.tsx");

function pidFile(home = openArcHome()): string {
  return join(home, "openarc.pid");
}

function logFile(home = openArcHome()): string {
  return join(home, "openarc.log");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readPid(file: string): number | undefined {
  if (!existsSync(file)) return undefined;
  const raw = readFileSync(file, "utf8").trim();
  const pid = Number(raw);
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function livePid(home = openArcHome()): number | undefined {
  const file = pidFile(home);
  const pid = readPid(file);
  if (!pid) return undefined;
  if (isAlive(pid)) return pid;
  try {
    unlinkSync(file);
  } catch {
    // A concurrent stop may have removed it already.
  }
  return undefined;
}

function acquireLock(home = openArcHome()): void {
  const file = pidFile(home);
  const running = livePid(home);
  if (running) {
    throw new ConfigError(
      `The openarc daemon is already running (pid ${running}).`,
      "Stop it with `openarc daemon stop`, or check `openarc daemon status`.",
    );
  }

  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(file, String(process.pid), { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    // It appeared between the check and the write; treat it as live.
    const other = readPid(file);
    throw new ConfigError(
      other ? `The openarc daemon is already running (pid ${other}).` : "Could not acquire the daemon lock.",
      "Check `openarc daemon status`, then remove the pid file if it is stale.",
    );
  }
}

function releaseLock(home = openArcHome()): void {
  const file = pidFile(home);
  if (readPid(file) === process.pid) {
    try {
      unlinkSync(file);
    } catch {
      // Already gone.
    }
  }
}

/** Prints whether the daemon is alive, its pid, and where its log lives. */
export function printDaemonStatus(home = openArcHome()): void {
  const pid = livePid(home);
  if (pid) {
    console.log(`${style.green("running")} · pid ${pid}`);
  } else {
    console.log(`${style.yellow("not running")}`);
  }
  console.log(`${style.dim("log ")}${logFile(home)}`);
  console.log(`${style.dim("pid ")}${pidFile(home)}`);
}

/** Sends SIGTERM to a running daemon, then waits for it to exit. */
export async function stopDaemon(home = openArcHome()): Promise<number> {
  const pid = readPid(pidFile(home));
  if (!pid) {
    console.log("openarc daemon is not running.");
    return 0;
  }
  if (!isAlive(pid)) {
    try {
      unlinkSync(pidFile(home));
    } catch {
      // Already gone.
    }
    console.log("openarc daemon is not running (removed a stale pid file).");
    return 0;
  }

  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    console.error(`Could not stop pid ${pid}: ${(error as Error).message}`);
    return 1;
  }

  for (let attempt = 0; attempt < 50; attempt += 1) {
    await delay(100);
    if (!isAlive(pid)) break;
  }
  if (isAlive(pid)) {
    try {
      process.kill(pid, "SIGKILL");
      console.log(`openarc daemon did not stop cleanly; killed pid ${pid}.`);
    } catch {
      console.error(`Could not kill pid ${pid}.`);
      return 1;
    }
  } else {
    console.log(`stopped openarc daemon (pid ${pid}).`);
  }

  if (readPid(pidFile(home)) === pid) {
    try {
      unlinkSync(pidFile(home));
    } catch {
      // Already gone.
    }
  }
  return 0;
}

export interface DaemonRunOptions {
  pollMs?: number;
  detach?: boolean;
  model?: string;
}

/** Starts the daemon in the foreground, or spawns a detached child. */
export async function runDaemon(container: OpenArc, options: DaemonRunOptions = {}): Promise<number> {
  const home = container.config.paths.home;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const log = logFile(home);

  if (options.detach) {
    const running = livePid(home);
    if (running) {
      throw new ConfigError(
        `The openarc daemon is already running (pid ${running}).`,
        "Stop it with `openarc daemon stop`.",
      );
    }

    mkdirSync(dirname(log), { recursive: true });
    const output = openSync(log, "a");
    const childArgs = ["--import", "tsx", ENTRY, "daemon", "--poll", String(Math.max(1, Math.round(pollMs / 1000)))];
    if (options.model) childArgs.push("--model", options.model);

    const child = spawn(process.execPath, childArgs, {
      cwd: BIN_DIR,
      detached: true,
      stdio: ["ignore", output, output],
      env: process.env,
    });
    closeSync(output);
    child.unref();

    if (child.pid === undefined) {
      throw new ConfigError("Could not start the daemon.", `Check ${log} for details.`);
    }

    // Catch the common failure fast: a child that dies before it can lock is
    // more useful as an error than as a pid the user thinks is running.
    await delay(750);
    if (child.exitCode !== null) {
      throw new ConfigError(
        `The daemon exited immediately (code ${child.exitCode}).`,
        `Check ${log} for details.`,
      );
    }

    console.log(`openarc daemon started in the background (pid ${child.pid}).`);
    console.log(`${style.dim("log ")}${log}`);
    return 0;
  }

  acquireLock(home);
  const write = (line: string) => {
    const stamped = `${new Date().toISOString()} ${line}`;
    appendFileSync(log, `${stamped}\n`, "utf8");
    if (process.stdout.isTTY) console.log(stamped);
  };

  // Unattended turns must never approve a dangerous tool call.
  container.setApprovals({ request: async () => "deny" });

  const controller = new AbortController();
  const onSignal = (signal: string) => {
    write(`received ${signal}`);
    controller.abort();
  };
  const onInt = () => onSignal("SIGINT");
  const onTerm = () => onSignal("SIGTERM");
  process.once("SIGINT", onInt);
  process.once("SIGTERM", onTerm);

  write(`daemon starting · pid ${process.pid} · polling every ${Math.round(pollMs / 1000)}s · log ${log}`);
  try {
    await container.createDaemon({ pollMs, log: write }).start(controller.signal);
    return 0;
  } finally {
    process.off("SIGINT", onInt);
    process.off("SIGTERM", onTerm);
    releaseLock(home);
    write("daemon exited");
  }
}

function when(date: Date | undefined): string {
  if (!date) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function statusLabel(job: Job): string {
  const text = (!job.enabled ? "off" : job.lastStatus ?? "waiting").padEnd(10);
  if (!job.enabled) return style.dim(text);
  if (job.lastStatus === "error") return style.red(text);
  if (job.lastStatus === "ok") return style.green(text);
  return style.cyan(text);
}

/** `openarc jobs` — list every scheduled prompt. */
export async function listJobs(container: OpenArc): Promise<void> {
  const jobs = await container.jobs.list();
  if (jobs.length === 0) {
    console.log("No scheduled jobs.");
    console.log(
      style.dim('  openarc job add Morning --cron "0 9 * * 1-5" --prompt "Summarize the news."'),
    );
    return;
  }

  console.log(
    `${style.bold("name".padEnd(20))}${style.bold("schedule".padEnd(18))}${style.bold(
      "next".padEnd(18),
    )}${style.bold("state".padEnd(10))}${style.bold("runs")}`,
  );
  for (const job of jobs) {
    console.log(
      `${job.name.padEnd(20)}${job.cron.padEnd(18)}${when(job.nextRunAt).padEnd(18)}${statusLabel(
        job,
      )}${job.runCount}`,
    );
  }
  console.log(style.dim(`\n${jobs.filter((job) => job.enabled).length} active · ${jobs.length} total`));
}

/** `openarc job ...` — create and inspect jobs, or run one now. */
export async function runJobCommand(
  container: OpenArc,
  options: { action: string; name: string; cron?: string; prompt?: string },
): Promise<number> {
  const { action, name } = options;

  if (action === "add") {
    const job = await container.jobs.add({
      name,
      cron: options.cron ?? "",
      prompt: options.prompt ?? "",
    });
    console.log(`added "${job.name}" · next run ${when(job.nextRunAt)} · ${job.cron}`);
    return 0;
  }

  if (action === "on" || action === "off") {
    const job = await container.jobs.setEnabled(name, action === "on");
    console.log(
      `${action === "on" ? "enabled" : "disabled"} "${job.name}"${
        job.nextRunAt ? ` · next run ${when(job.nextRunAt)}` : ""
      }`,
    );
    return 0;
  }

  if (action === "rm") {
    const job = await container.jobs.remove(name);
    console.log(`removed "${job.name}"`);
    return 0;
  }

  if (action === "runs") {
    const job = await container.jobs.require(name);
    const runs = await container.jobs.runs(name, 10);
    if (runs.length === 0) {
      console.log(`"${job.name}" has not run yet.`);
      return 0;
    }
    for (const run of runs) {
      const head = `${when(run.startedAt)} ${run.status.padEnd(7)} ${run.sessionId.slice(0, 8)}`;
      console.log(head);
      if (run.output) console.log(`  ${style.dim(run.output.replace(/\s+/g, " ").slice(0, 160))}`);
      if (run.error) console.log(`  ${style.red(run.error)}`);
    }
    return 0;
  }

  if (action === "run") {
    const job = await container.jobs.require(name);
    // Manual job runs still count as unattended: never approve dangerous tools.
    container.setApprovals({ request: async () => "deny" });
    const run = await container.runJob.execute(job);
    console.log(`${run.status === "ok" ? style.green("ok") : style.red("error")} · ${job.name}`);
    if (run.output) console.log(run.output);
    if (run.error) console.error(style.red(run.error));
    return run.status === "ok" ? 0 : 1;
  }

  throw new ConfigError(`Unknown job action: ${action}`);
}
