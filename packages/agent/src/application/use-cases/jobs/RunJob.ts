import { randomUUID } from "node:crypto";
import type { Job, JobRun } from "../../../domain/entities";
import type { AgentEvent } from "../../../domain/events";
import { toMessage } from "../../../domain/errors";
import type { Clock, JobStore, SessionStore } from "../../../domain/ports/platform";

export interface ConversationRunner {
  execute(input: { text: string; sessionId: string }): AsyncGenerator<AgentEvent>;
}

export interface RunJobDeps {
  jobs: JobStore;
  agent: ConversationRunner;
  sessions: SessionStore;
  clock: Clock;
  maxOutputChars?: number;
}

function excerpt(value: string, max: number): string {
  const clean = value.trim();
  return clean.length <= max ? clean : `${clean.slice(0, max)}…`;
}

/** Runs one job as a normal agent turn in a fresh session. */
export class RunJob {
  constructor(private readonly deps: RunJobDeps) {}

  async execute(job: Job): Promise<JobRun> {
    const startedAt = this.deps.clock.now();
    const sessionId = this.deps.sessions.newSessionId();
    const run: JobRun = {
      id: randomUUID(),
      jobId: job.id,
      sessionId,
      startedAt,
      status: "running",
    };
    await this.deps.jobs.recordRun(run);

    let output = "";
    let error: string | undefined;

    try {
      for await (const event of this.deps.agent.execute({ text: job.prompt, sessionId })) {
        if (event.type === "assistant.message") {
          output = event.text;
        } else if (event.type === "error") {
          error = event.hint ? `${event.message} (${event.hint})` : event.message;
        }
      }
      if (!error && !output.trim()) error = "the agent produced no answer";
    } catch (caught) {
      error = toMessage(caught);
    }

    const finishedAt = this.deps.clock.now();
    const status = error ? "error" : "ok";
    const storedOutput = output.trim() ? excerpt(output, this.deps.maxOutputChars ?? 8000) : undefined;
    const storedError = error ? excerpt(error, 2000) : undefined;

    await this.deps.jobs.finishRun(run.id, status, storedOutput, storedError, finishedAt);
    await this.deps.jobs.markResult(job.id, status, storedError, finishedAt);
    await this.deps.jobs.markRun(job.id, startedAt, finishedAt);

    return {
      ...run,
      finishedAt,
      status,
      ...(storedOutput ? { output: storedOutput } : {}),
      ...(storedError ? { error: storedError } : {}),
    };
  }
}
