import { spawn } from "node:child_process";
import type { ShellResult, ShellRunner } from "../../domain/ports/platform";

const MAX_OUTPUT = 120_000;

function scrubEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)/i.test(key)) delete env[key];
  }
  return env;
}

export class LocalShellRunner implements ShellRunner {
  async run(
    command: string,
    options: { cwd: string; timeoutMs: number; signal?: AbortSignal },
  ): Promise<ShellResult> {
    const shell = process.env.SHELL || "/bin/zsh";
    const started = performance.now();

    return new Promise<ShellResult>((resolve) => {
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      let settled = false;

      const child = spawn(shell, ["-lc", command], {
        cwd: options.cwd,
        env: scrubEnv(),
        stdio: ["ignore", "pipe", "pipe"],
      });

      const finish = (code: number | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
        resolve({
          code,
          stdout,
          stderr,
          timedOut,
          durationMs: Math.round(performance.now() - started),
        });
      };

      const terminate = (): void => {
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 1500).unref();
      };

      const timer = setTimeout(() => {
        timedOut = true;
        terminate();
      }, options.timeoutMs);

      const abort = (): void => terminate();
      options.signal?.addEventListener("abort", abort, { once: true });

      child.stdout?.on("data", (chunk: Buffer) => {
        if (stdout.length < MAX_OUTPUT) {
          stdout += chunk.toString("utf8").slice(0, MAX_OUTPUT - stdout.length);
        }
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderr.length < MAX_OUTPUT) {
          stderr += chunk.toString("utf8").slice(0, MAX_OUTPUT - stderr.length);
        }
      });

      child.on("error", (error) => {
        stderr += `\n${error.message}`;
        finish(null);
      });
      child.on("close", (code) => finish(code));
    });
  }
}
