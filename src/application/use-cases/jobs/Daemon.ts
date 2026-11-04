import type { JobRun } from "../../../domain/entities";
import { toMessage } from "../../../domain/errors";
import type { Clock, JobStore } from "../../../domain/ports/platform";
import { nextCronRun, parseCron } from "../../../domain/services/Cron";
import type { RunJob } from "./RunJob";
import type { IdleAuthor } from "../capabilities/IdleAuthor";

export interface DaemonDeps {
  jobs: JobStore;
  runner: RunJob;
  clock: Clock;
  pollMs: number;
  log: (line: string) => void;
  /** Resolves after `ms`, or sooner when the daemon is asked to stop. */
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Optional opportunistic authoring while the scheduler is quiet. */
  idle?: Pick<IdleAuthor, "maybeRun">;
}

export interface DaemonOptions {
  pollMs?: number;
  log?: (line: string) => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/**
 * Polls for due jobs and runs them one at a time. A job is claimed by moving
 * its next_run_at forward before execution, so a crash cannot loop it.
 */
export class Daemon {
  constructor(private readonly deps: DaemonDeps) {}

  async start(signal: AbortSignal): Promise<void> {
    const now = this.deps.clock.now();
    const recovered = await this.deps.jobs.recoverRunning(now);
    if (recovered > 0) {
      this.deps.log(`marked ${recovered} interrupted run(s) as failed`);
    }

    const jobs = await this.deps.jobs.list();
    const active = jobs.filter((job) => job.enabled).length;
    this.deps.log(
      `scheduler ready · ${active} active job(s) · polling every ${Math.round(this.deps.pollMs / 1000)}s`,
    );

    let lastActivity = this.deps.clock.now();

    while (!signal.aborted) {
      let ranJobs = false;
      try {
        const runs = await this.tick(this.deps.clock.now());
        ranJobs = runs.length > 0;
        if (ranJobs) lastActivity = this.deps.clock.now();
      } catch (error) {
        this.deps.log(`scheduler error: ${toMessage(error)}`);
      }

      if (!ranJobs && this.deps.idle && !signal.aborted) {
        await this.deps.idle.maybeRun(this.deps.clock.now(), lastActivity, signal);
      }

      if (signal.aborted) break;
      await this.deps.sleep(this.deps.pollMs, signal);
    }

    this.deps.log("scheduler stopped");
  }

  /** Runs every job that is due at `now`. Returns the runs it started. */
  async tick(now: Date): Promise<JobRun[]> {
    const due = await this.deps.jobs.dueAt(now);
    const runs: JobRun[] = [];

    for (const job of due) {
      let claimed = job;
      try {
        const next = nextCronRun(parseCron(job.cron), now);
        claimed = { ...job, nextRunAt: next, updatedAt: now };
        await this.deps.jobs.save(claimed);
      } catch (error) {
        // A broken stored schedule must not wedge the scheduler. Disable it so
        // the next poll does not report the same error forever.
        this.deps.log(`job "${job.name}" has an invalid schedule: ${toMessage(error)}`);
        await this.deps.jobs
          .save({ ...job, enabled: false, nextRunAt: undefined, updatedAt: now })
          .catch(() => undefined);
        await this.deps.jobs
          .markResult(job.id, "error", toMessage(error), now)
          .catch(() => undefined);
        continue;
      }

      this.deps.log(`job "${job.name}" starting`);
      const run = await this.deps.runner.execute(claimed);
      runs.push(run);
      const duration = run.finishedAt
        ? Math.max(0, run.finishedAt.getTime() - run.startedAt.getTime())
        : 0;
      this.deps.log(
        `job "${job.name}" ${run.status} in ${Math.round(duration / 1000)}s${run.error ? `: ${run.error}` : ""}`,
      );
    }

    return runs;
  }
}
