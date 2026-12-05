import type { Job, JobRun, JobStatus } from "../../../domain/entities";
import { StorageError } from "../../../domain/errors";
import type { JobStore } from "../../../domain/ports/platform";
import type { Database } from "./Database";

interface JobRow {
  id: string;
  name: string;
  cron: string;
  prompt: string;
  enabled: number;
  created_at: string;
  updated_at: string;
  last_run_at: string | null;
  next_run_at: string | null;
  last_status: string | null;
  last_error: string | null;
  run_count: number;
}

interface RunRow {
  id: string;
  job_id: string;
  session_id: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  output: string | null;
  error: string | null;
}

const STATUSES: JobStatus[] = ["running", "ok", "error"];

function toStatus(value: string | null): JobStatus | undefined {
  return value && STATUSES.includes(value as JobStatus) ? (value as JobStatus) : undefined;
}

function toJob(row: JobRow): Job {
  return {
    id: row.id,
    name: row.name,
    cron: row.cron,
    prompt: row.prompt,
    enabled: row.enabled === 1,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    ...(row.last_run_at ? { lastRunAt: new Date(row.last_run_at) } : {}),
    ...(row.next_run_at ? { nextRunAt: new Date(row.next_run_at) } : {}),
    ...(toStatus(row.last_status) ? { lastStatus: toStatus(row.last_status) } : {}),
    ...(row.last_error ? { lastError: row.last_error } : {}),
    runCount: row.run_count,
  };
}

function toRun(row: RunRow): JobRun {
  return {
    id: row.id,
    jobId: row.job_id,
    sessionId: row.session_id,
    startedAt: new Date(row.started_at),
    ...(row.finished_at ? { finishedAt: new Date(row.finished_at) } : {}),
    status: toStatus(row.status) ?? "error",
    ...(row.output ? { output: row.output } : {}),
    ...(row.error ? { error: row.error } : {}),
  };
}

export class SqliteJobStore implements JobStore {
  constructor(private readonly db: Database) {}

  async save(job: Job): Promise<void> {
    try {
      this.db.raw
        .prepare(
          `INSERT INTO jobs(id, name, cron, prompt, enabled, created_at, updated_at,
                            last_run_at, next_run_at, last_status, last_error, run_count)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             cron = excluded.cron,
             prompt = excluded.prompt,
             enabled = excluded.enabled,
             updated_at = excluded.updated_at,
             last_run_at = excluded.last_run_at,
             next_run_at = excluded.next_run_at,
             last_status = excluded.last_status,
             last_error = excluded.last_error,
             run_count = excluded.run_count`,
        )
        .run(
          job.id,
          job.name,
          job.cron,
          job.prompt,
          job.enabled ? 1 : 0,
          job.createdAt.toISOString(),
          job.updatedAt.toISOString(),
          job.lastRunAt?.toISOString() ?? null,
          job.nextRunAt?.toISOString() ?? null,
          job.lastStatus ?? null,
          job.lastError ?? null,
          job.runCount,
        );
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed: jobs.name")) {
        throw new StorageError(
          `A job named "${job.name}" already exists.`,
          "Pick a different name, or remove the existing job with `openarc job rm <name>`.",
          { cause: error },
        );
      }
      throw error;
    }
  }

  async byIdOrName(reference: string): Promise<Job | undefined> {
    const row = this.db.raw
      .prepare("SELECT * FROM jobs WHERE id = ? OR name = ? COLLATE NOCASE LIMIT 1")
      .get(reference, reference) as JobRow | undefined;
    return row ? toJob(row) : undefined;
  }

  async list(): Promise<Job[]> {
    const rows = this.db.raw
      .prepare(
        "SELECT * FROM jobs ORDER BY enabled DESC, next_run_at IS NULL, next_run_at, name COLLATE NOCASE",
      )
      .all() as unknown as JobRow[];
    return rows.map(toJob);
  }

  async dueAt(now: Date): Promise<Job[]> {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM jobs
         WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
         ORDER BY next_run_at`,
      )
      .all(now.toISOString()) as unknown as JobRow[];
    return rows.map(toJob);
  }

  async delete(id: string): Promise<void> {
    this.db.raw.prepare("DELETE FROM job_runs WHERE job_id = ?").run(id);
    this.db.raw.prepare("DELETE FROM jobs WHERE id = ?").run(id);
  }

  async recordRun(run: JobRun): Promise<void> {
    this.db.raw
      .prepare(
        `INSERT INTO job_runs(id, job_id, session_id, started_at, finished_at, status, output, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.id,
        run.jobId,
        run.sessionId,
        run.startedAt.toISOString(),
        run.finishedAt?.toISOString() ?? null,
        run.status,
        run.output ?? null,
        run.error ?? null,
      );
  }

  async finishRun(
    runId: string,
    status: Exclude<JobStatus, "running">,
    output: string | undefined,
    error: string | undefined,
    at: Date,
  ): Promise<void> {
    this.db.raw
      .prepare(
        "UPDATE job_runs SET status = ?, output = ?, error = ?, finished_at = ? WHERE id = ?",
      )
      .run(status, output ?? null, error ?? null, at.toISOString(), runId);
  }

  async runs(jobId: string, limit: number): Promise<JobRun[]> {
    const rows = this.db.raw
      .prepare("SELECT * FROM job_runs WHERE job_id = ? ORDER BY started_at DESC LIMIT ?")
      .all(jobId, limit) as unknown as RunRow[];
    return rows.map(toRun);
  }

  async markResult(
    jobId: string,
    status: Exclude<JobStatus, "running">,
    error: string | undefined,
    at: Date,
  ): Promise<void> {
    this.db.raw
      .prepare("UPDATE jobs SET last_status = ?, last_error = ?, updated_at = ? WHERE id = ?")
      .run(status, error ?? null, at.toISOString(), jobId);
  }

  async markRun(jobId: string, startedAt: Date, at: Date): Promise<void> {
    this.db.raw
      .prepare(
        "UPDATE jobs SET run_count = run_count + 1, last_run_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(startedAt.toISOString(), at.toISOString(), jobId);
  }

  async recoverRunning(at: Date): Promise<number> {
    const timestamp = at.toISOString();
    this.db.raw
      .prepare(
        `UPDATE jobs
         SET last_status = 'error',
             last_error = COALESCE(last_error, 'interrupted: daemon stopped'),
             updated_at = ?
         WHERE id IN (SELECT DISTINCT job_id FROM job_runs WHERE status = 'running')`,
      )
      .run(timestamp);
    const result = this.db.raw
      .prepare(
        `UPDATE job_runs
         SET status = 'error', error = COALESCE(error, 'interrupted: daemon stopped'), finished_at = ?
         WHERE status = 'running'`,
      )
      .run(timestamp);
    return Number(result.changes);
  }
}
