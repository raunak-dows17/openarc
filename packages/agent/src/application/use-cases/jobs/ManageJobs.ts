import { randomUUID } from "node:crypto";
import type { Job, JobRun } from "../../../domain/entities";
import { PolicyError } from "../../../domain/errors";
import type { Clock, JobStore } from "../../../domain/ports/platform";
import { nextCronRun, parseCron } from "../../../domain/services/Cron";

export interface JobInput {
  name: string;
  cron: string;
  prompt: string;
  enabled?: boolean;
}

export interface JobDeps {
  jobs: JobStore;
  clock: Clock;
}

const MAX_NAME = 60;
const MAX_PROMPT = 8000;

function cleanName(value: string): string {
  const name = value.replace(/\s+/g, " ").trim();
  if (!name) throw new PolicyError("A job needs a name.");
  if (name.length > MAX_NAME) throw new PolicyError(`Job names are limited to ${MAX_NAME} characters.`);
  return name;
}

function cleanCron(value: string): string {
  const cron = value.replace(/\s+/g, " ").trim();
  if (!cron) {
    throw new PolicyError(
      "A job needs a cron schedule.",
      "Example: 0 9 * * 1-5 runs at 09:00 on weekdays.",
    );
  }
  parseCron(cron);
  return cron;
}

function cleanPrompt(value: string): string {
  const prompt = value.trim();
  if (!prompt) throw new PolicyError("A job needs a prompt to run.");
  if (prompt.length > MAX_PROMPT) {
    throw new PolicyError(`Job prompts are limited to ${MAX_PROMPT} characters.`);
  }
  return prompt;
}

/** Creates and edits scheduled jobs. Execution lives in RunJob/Daemon. */
export class ManageJobs {
  constructor(private readonly deps: JobDeps) {}

  async add(input: JobInput): Promise<Job> {
    const name = cleanName(input.name);
    const existing = await this.deps.jobs.byIdOrName(name);
    if (existing && existing.name.toLowerCase() === name.toLowerCase()) {
      throw new PolicyError(
        `A job named "${name}" already exists.`,
        "Remove it first with `openarc job rm <name>`, or choose another name.",
      );
    }

    const now = this.deps.clock.now();
    const cron = cleanCron(input.cron);
    const job: Job = {
      id: randomUUID(),
      name,
      cron,
      prompt: cleanPrompt(input.prompt),
      enabled: input.enabled ?? true,
      createdAt: now,
      updatedAt: now,
      nextRunAt: (input.enabled ?? true) ? nextCronRun(parseCron(cron), now) : undefined,
      runCount: 0,
    };
    await this.deps.jobs.save(job);
    return job;
  }

  async list(): Promise<Job[]> {
    return this.deps.jobs.list();
  }

  async setEnabled(reference: string, enabled: boolean): Promise<Job> {
    const job = await this.require(reference);
    const now = this.deps.clock.now();
    const next = { ...job, enabled, updatedAt: now };
    if (enabled) {
      next.nextRunAt = nextCronRun(parseCron(job.cron), now);
    } else {
      delete next.nextRunAt;
    }
    await this.deps.jobs.save(next);
    return next;
  }

  async remove(reference: string): Promise<Job> {
    const job = await this.require(reference);
    await this.deps.jobs.delete(job.id);
    return job;
  }

  async runs(reference: string, limit = 5): Promise<JobRun[]> {
    const job = await this.require(reference);
    return this.deps.jobs.runs(job.id, limit);
  }

  async require(reference: string): Promise<Job> {
    const value = reference.trim();
    if (!value) {
      throw new PolicyError("Name a job.", "Use `openarc jobs` to list them.");
    }
    const job = await this.deps.jobs.byIdOrName(value);
    if (!job) {
      const all = await this.deps.jobs.list();
      throw new PolicyError(
        `No job named "${value}".`,
        all.length > 0
          ? `Available: ${all.map((entry) => entry.name).join(", ")}.`
          : "Add one with `openarc job add <name> --cron \"...\" --prompt \"...\"`.",
      );
    }
    return job;
  }
}
