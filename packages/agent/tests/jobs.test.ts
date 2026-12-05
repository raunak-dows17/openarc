import { describe, expect, it } from "vitest";
import { Daemon } from "../src/application/use-cases/jobs/Daemon";
import { ManageJobs } from "../src/application/use-cases/jobs/ManageJobs";
import { RunJob } from "../src/application/use-cases/jobs/RunJob";
import type { Job } from "../src/domain/entities";
import { PolicyError } from "../src/domain/errors";
import type { AgentEvent } from "../src/domain/events";
import { FakeJobStore, FakeSessionStore } from "./helpers/fakes";

const NOW = new Date("2026-11-02T09:00:00Z");
const clock = { now: () => NOW };

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: "job-1",
    name: "Morning brief",
    cron: "* * * * *",
    prompt: "Summarize the news.",
    enabled: true,
    createdAt: NOW,
    updatedAt: NOW,
    nextRunAt: NOW,
    runCount: 0,
    ...overrides,
  };
}

function agentReturning(text: string): { execute(input: { text: string; sessionId: string }): AsyncGenerator<AgentEvent> } {
  return {
    async *execute(input: { text: string; sessionId: string }): AsyncGenerator<AgentEvent> {
      yield { type: "turn.started", turnId: "t1" };
      yield { type: "assistant.message", text: `${text} → ${text}`, citations: [] };
      yield { type: "turn.completed", steps: 1 };
    },
  };
}

function buildRunner(store: FakeJobStore, agent = agentReturning("done")) {
  const sessions = new FakeSessionStore();
  return { runner: new RunJob({ jobs: store, agent, sessions, clock }), sessions };
}

describe("job management", () => {
  it("creates an enabled job and schedules its next run", async () => {
    const store = new FakeJobStore();
    const jobs = new ManageJobs({ jobs: store, clock });

    const job = await jobs.add({ name: "  Morning   brief ", cron: " * * * * * ", prompt: " hi " });

    expect(job.name).toBe("Morning brief");
    expect(job.cron).toBe("* * * * *");
    expect(job.prompt).toBe("hi");
    expect(job.enabled).toBe(true);
    expect(job.nextRunAt?.getTime()).toBe(NOW.getTime() + 60_000);
    expect(await store.byIdOrName("morning brief")).toBeDefined();
  });

  it("can create a disabled job with no next run", async () => {
    const store = new FakeJobStore();
    const jobs = new ManageJobs({ jobs: store, clock });

    const job = await jobs.add({ name: "Later", cron: "0 9 * * *", prompt: "hi", enabled: false });

    expect(job.enabled).toBe(false);
    expect(job.nextRunAt).toBeUndefined();
  });

  it("rejects duplicates without regard to case", async () => {
    const jobs = new ManageJobs({ jobs: new FakeJobStore(), clock });
    await jobs.add({ name: "Morning brief", cron: "0 9 * * *", prompt: "hi" });

    await expect(
      jobs.add({ name: "morning BRIEF", cron: "0 10 * * *", prompt: "again" }),
    ).rejects.toBeInstanceOf(PolicyError);
  });

  it("validates the name, schedule, and prompt", async () => {
    const jobs = new ManageJobs({ jobs: new FakeJobStore(), clock });

    await expect(jobs.add({ name: " ", cron: "0 9 * * *", prompt: "hi" })).rejects.toThrow(/name/i);
    await expect(jobs.add({ name: "A", cron: "nope", prompt: "hi" })).rejects.toThrow(/Invalid cron/);
    await expect(jobs.add({ name: "B", cron: "0 9 * * *", prompt: " " })).rejects.toThrow(/prompt/i);
  });

  it("toggles a job and resets or clears its next run", async () => {
    const jobs = new ManageJobs({ jobs: new FakeJobStore(), clock });
    await jobs.add({ name: "Morning brief", cron: "* * * * *", prompt: "hi" });

    const off = await jobs.setEnabled("Morning brief", false);
    expect(off.enabled).toBe(false);
    expect(off.nextRunAt).toBeUndefined();

    const on = await jobs.setEnabled("Morning brief", true);
    expect(on.enabled).toBe(true);
    expect(on.nextRunAt?.getTime()).toBe(NOW.getTime() + 60_000);
  });

  it("removes a job and explains an unknown one", async () => {
    const store = new FakeJobStore();
    const jobs = new ManageJobs({ jobs: store, clock });
    await jobs.add({ name: "Morning brief", cron: "0 9 * * *", prompt: "hi" });
    await jobs.add({ name: "Weekly", cron: "0 9 * * 1", prompt: "hi" });

    const removed = await jobs.remove("morning brief");
    expect(removed.name).toBe("Morning brief");
    expect(await jobs.list()).toHaveLength(1);

    await expect(jobs.require("Ghost")).rejects.toMatchObject({
      hint: expect.stringContaining("Available: Weekly"),
    });
  });
});

describe("running a job", () => {
  it("runs the prompt in a fresh session and records the result", async () => {
    const store = new FakeJobStore();
    const job = makeJob({ prompt: "Check the build" });
    await store.save(job);
    const prompts: string[] = [];
    const agent = {
      async *execute(input: { text: string; sessionId: string }): AsyncGenerator<AgentEvent> {
        prompts.push(input.text);
        yield { type: "assistant.message", text: input.text, citations: [] };
      },
    };
    const { runner, sessions } = buildRunner(store, agent);

    const run = await runner.execute(job);

    expect(prompts).toEqual(["Check the build"]);
    expect(run.status).toBe("ok");
    expect(run.output).toBe("Check the build");
    expect(run.sessionId).toBe(sessions.newSessionId());
    expect(store.jobs[0]?.lastStatus).toBe("ok");
    expect(store.jobs[0]?.lastError).toBeUndefined();
    expect(store.jobs[0]?.runCount).toBe(1);
    expect(store.jobs[0]?.lastRunAt?.getTime()).toBe(NOW.getTime());
    expect(await store.runs(job.id, 5)).toHaveLength(1);
  });

  it("records an error from the agent", async () => {
    const store = new FakeJobStore();
    const job = makeJob();
    await store.save(job);
    const agent = {
      async *execute(): AsyncGenerator<AgentEvent> {
        yield { type: "error", message: "model unavailable", hint: "start ollama" };
      },
    };
    const { runner } = buildRunner(store, agent);

    const run = await runner.execute(job);

    expect(run.status).toBe("error");
    expect(run.error).toContain("model unavailable");
    expect(store.jobs[0]?.lastStatus).toBe("error");
    expect(store.jobs[0]?.lastError).toContain("start ollama");
  });

  it("treats an empty answer as an error", async () => {
    const store = new FakeJobStore();
    const job = makeJob();
    await store.save(job);
    const agent = {
      async *execute(): AsyncGenerator<AgentEvent> {
        yield { type: "turn.completed", steps: 1 };
      },
    };
    const { runner } = buildRunner(store, agent);

    const run = await runner.execute(job);

    expect(run.status).toBe("error");
    expect(run.error).toMatch(/no answer/i);
  });
});

describe("daemon scheduling", () => {
  it("claims a due job before running it and advances the schedule", async () => {
    const store = new FakeJobStore();
    const job = makeJob();
    await store.save(job);
    const { runner } = buildRunner(store);
    const logs: string[] = [];
    const daemon = new Daemon({
      jobs: store,
      runner,
      clock,
      pollMs: 1000,
      log: (line) => logs.push(line),
      sleep: async () => {},
    });

    const runs = await daemon.tick(NOW);

    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("ok");
    const saved = await store.byIdOrName(job.id);
    expect(saved?.runCount).toBe(1);
    expect(saved?.lastRunAt?.getTime()).toBe(NOW.getTime());
    expect(saved?.nextRunAt?.getTime()).toBe(NOW.getTime() + 60_000);
    expect(logs).toEqual(
      expect.arrayContaining([expect.stringContaining('job "Morning brief" starting')]),
    );

    // The schedule has moved on, so the same minute cannot run it twice.
    expect(await daemon.tick(NOW)).toHaveLength(0);
    expect(await store.runs(job.id, 5)).toHaveLength(1);
  });

  it("never runs a disabled job", async () => {
    const store = new FakeJobStore();
    await store.save(makeJob({ enabled: false }));
    const { runner } = buildRunner(store);
    const daemon = new Daemon({
      jobs: store,
      runner,
      clock,
      pollMs: 1000,
      log: () => {},
      sleep: async () => {},
    });

    expect(await daemon.tick(NOW)).toHaveLength(0);
  });

  it("reports a broken stored schedule without wedging the loop", async () => {
    const store = new FakeJobStore();
    const job = makeJob({ cron: "not a cron" });
    await store.save(job);
    const { runner } = buildRunner(store);
    const logs: string[] = [];
    const daemon = new Daemon({
      jobs: store,
      runner,
      clock,
      pollMs: 1000,
      log: (line) => logs.push(line),
      sleep: async () => {},
    });

    expect(await daemon.tick(NOW)).toHaveLength(0);
    expect(logs.some((line) => line.includes("invalid schedule"))).toBe(true);
    const broken = await store.byIdOrName(job.id);
    expect(broken?.lastStatus).toBe("error");
    expect(broken?.enabled).toBe(false);
    expect(await daemon.tick(NOW)).toHaveLength(0);
  });

  it("recovers interrupted runs and stops promptly", async () => {
    const store = new FakeJobStore();
    await store.save(makeJob({ enabled: false }));
    await store.recordRun({
      id: "run-old",
      jobId: "job-1",
      sessionId: "s-old",
      startedAt: NOW,
      status: "running",
    });
    const { runner } = buildRunner(store);
    const logs: string[] = [];
    const controller = new AbortController();
    const daemon = new Daemon({
      jobs: store,
      runner,
      clock,
      pollMs: 60_000,
      log: (line) => logs.push(line),
      sleep: async () => controller.abort(),
    });

    await daemon.start(controller.signal);

    expect(logs.some((line) => line.includes("marked 1 interrupted run"))).toBe(true);
    expect(logs.at(-1)).toBe("scheduler stopped");
    expect((await store.runs("job-1", 5))[0]?.status).toBe("error");
    expect((await store.runs("job-1", 5))[0]?.finishedAt).toBeDefined();
    expect((await store.byIdOrName("job-1"))?.lastStatus).toBe("error");
  });
});
