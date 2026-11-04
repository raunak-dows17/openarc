import { describe, expect, it } from "vitest";
import { isUserAllowed } from "../src/interface/telegram/allowlist";
import {
  TelegramBot,
  chunkMessage,
  parseCommand,
} from "../src/interface/telegram/TelegramBot";
import type { AuthoredTool, Job, Skill } from "../src/domain/entities";
import {
  FakeTelegramApi,
  FakeTelegramRuntime,
  privateMessage,
} from "./helpers/telegram";

function build(options: { allowed?: string[]; runtime?: FakeTelegramRuntime } = {}) {
  const api = new FakeTelegramApi();
  const runtime = options.runtime ?? new FakeTelegramRuntime();
  const bot = new TelegramBot({
    api,
    runtime,
    allowedUsers: options.allowed ?? ["42"],
    approvalTimeoutMs: 50,
    log: () => {},
  });
  return { api, runtime, bot };
}

async function waitFor(check: () => boolean, timeoutMs = 1_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("telegram helpers", () => {
  it("matches numeric ids and usernames but never wildcards", () => {
    expect(isUserAllowed({ id: 42, username: "Raunak" }, ["42"])).toBe(true);
    expect(isUserAllowed({ id: 42, username: "Raunak" }, ["@raunak"])).toBe(true);
    expect(isUserAllowed({ id: 42, username: "Raunak" }, ["raunak"])).toBe(true);
    expect(isUserAllowed({ id: 42, username: "Raunak" }, ["43", "@someone"])).toBe(false);
    expect(isUserAllowed({ id: 42, username: "Raunak" }, ["*"])).toBe(false);
  });

  it("parses commands with an optional bot suffix", () => {
    expect(parseCommand("/stats")).toEqual({ command: "stats", arg: "" });
    expect(parseCommand("/good helpful")).toEqual({ command: "good", arg: "helpful" });
    expect(parseCommand("/jobs@openarc_bot now")).toEqual({ command: "jobs", arg: "now" });
    expect(parseCommand("hello")).toBeUndefined();
  });

  it("splits long Telegram messages without dropping text", () => {
    const text = `${"a".repeat(2500)}\n${"b".repeat(4000)}\n${"c".repeat(1000)}`;
    const chunks = chunkMessage(text, 3900);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 3900)).toBe(true);
    expect(chunks.join("")).toContain("a".repeat(2500));
    expect(chunks.join("")).toContain("c".repeat(1000));
  });
});

describe("telegram bot", () => {
  it("runs a turn in the chat's session and appends sources", async () => {
    const { api, runtime, bot } = build();
    runtime.answers.push({
      text: "Node 26 is the current LTS.",
      citations: [
        {
          title: "Node.js releases",
          url: "https://nodejs.org/en/about/previous-releases",
          fetchedAt: new Date(),
          stale: false,
        },
      ],
    });

    await bot.handleUpdate(privateMessage("what is the latest node lts?"));

    expect(runtime.executed).toEqual([
      { text: "what is the latest node lts?", sessionId: "session-test-1" },
    ]);
    const reply = api.texts("42").at(-1) ?? "";
    expect(reply).toContain("Node 26 is the current LTS.");
    expect(reply).toContain("Sources:");
    expect(reply).toContain("https://nodejs.org/en/about/previous-releases");
    expect(api.actions.some((action) => action.action === "typing")).toBe(true);

    await bot.handleUpdate(privateMessage("/sources"));
    expect(api.texts("42").at(-1)).toContain("https://nodejs.org/en/about/previous-releases");
  });

  it("keeps sessions per chat and rotates them on /new", async () => {
    const { api, runtime, bot } = build({ allowed: ["42", "99"] });

    await bot.handleUpdate(privateMessage("/whoami"));
    expect(api.texts("42").at(-1)).toContain("session-test-1");

    await bot.handleUpdate(privateMessage("/new"));
    expect(api.texts("42").at(-1)).toContain("session-test-2");

    await bot.handleUpdate(privateMessage("hello again"));
    expect(runtime.executed.at(-1)?.sessionId).toBe("session-test-2");

    await bot.handleUpdate(privateMessage("hi", { chatId: 99, userId: 99, username: "other" }));
    expect(runtime.executed.at(-1)?.sessionId).toBe("session-test-3");
  });

  it("reports stats, memory, identity, models, and context", async () => {
    const { api, runtime, bot } = build();
    runtime.answers.push({
      text: "done",
      context: {
        numCtx: 8192,
        used: 1200,
        sections: { system: 300, history: 900 },
        omittedHistory: 0,
        memoryHits: 2,
        evidenceHits: 1,
        toolCount: 3,
      },
    });

    await bot.handleUpdate(privateMessage("/stats"));
    expect(api.texts("42").at(-1)).toContain("feedback: 1 good");
    expect(api.texts("42").at(-1)).toContain("fake-model: 1/1");

    await bot.handleUpdate(privateMessage("/memory"));
    expect(api.texts("42").at(-1)).toContain("memories: 3");
    expect(api.texts("42").at(-1)).toContain("knowledge: 2");

    await bot.handleUpdate(privateMessage("/profile"));
    expect(api.texts("42").at(-1)).toContain("agent: Nova");
    expect(api.texts("42").at(-1)).toContain("persona: Default");

    await bot.handleUpdate(privateMessage("/model"));
    expect(api.texts("42").at(-1)).toContain("current: fake-model");
    await bot.handleUpdate(privateMessage("/model small-model"));
    expect(runtime.modelSwitches).toEqual(["small-model"]);
    expect(api.texts("42").at(-1)).toContain("now using small-model");

    await bot.handleUpdate(privateMessage("/models"));
    expect(api.texts("42").at(-1)).toContain("● small-model");

    await bot.handleUpdate(privateMessage("run it"));
    await bot.handleUpdate(privateMessage("/context"));
    expect(api.texts("42").at(-1)).toContain("1200/8192 tokens");
    expect(api.texts("42").at(-1)).toContain("2 memories");
  });

  it("rates the last turn with /good and /bad", async () => {
    const { api, runtime, bot } = build();

    await bot.handleUpdate(privateMessage("hello"));
    await bot.handleUpdate(privateMessage("/good useful"));
    expect(runtime.feedbackCalls.at(-1)).toMatchObject({
      sessionId: "session-test-1",
      rating: "good",
      note: "useful",
    });
    expect(api.texts("42").at(-1)).toContain("reinforced 1 memory");

    await bot.handleUpdate(privateMessage("/bad wrong"));
    expect(runtime.feedbackCalls.at(-1)).toMatchObject({
      sessionId: "session-test-1",
      rating: "bad",
      note: "wrong",
    });
    expect(api.texts("42").at(-1)).toContain("disputed 1 source");
  });

  it("lists scheduled jobs and handles an empty list", async () => {
    const { api, runtime, bot } = build();

    await bot.handleUpdate(privateMessage("/jobs"));
    expect(api.texts("42").at(-1)).toContain("no jobs yet");

    const job: Job = {
      id: "job-1",
      name: "Morning brief",
      cron: "0 9 * * 1-5",
      prompt: "Summarize the news.",
      enabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      nextRunAt: new Date(),
      runCount: 2,
      lastStatus: "ok",
    };
    runtime.jobList = [job];
    await bot.handleUpdate(privateMessage("/jobs"));
    expect(api.texts("42").at(-1)).toContain("Morning brief");
    expect(api.texts("42").at(-1)).toContain("0 9 * * 1-5");
    expect(api.texts("42").at(-1)).toContain("2 run(s)");
  });

  it("lists, approves, and disables skills and authored tools", async () => {
    const { api, runtime, bot } = build();
    const now = new Date();

    await bot.handleUpdate(privateMessage("/skills"));
    expect(api.texts("42").at(-1)).toContain("no skills yet");

    const skill: Skill = {
      id: "triage",
      name: "triage",
      description: "Use when triaging issues.",
      content: "Classify the issue.",
      enabled: true,
      status: "pending",
      source: "agent",
      createdAt: now,
      updatedAt: now,
    };
    runtime.skills.push(skill);
    await bot.handleUpdate(privateMessage("/skills"));
    expect(api.texts("42").at(-1)).toContain("pending triage");
    expect(api.texts("42").at(-1)).toContain("/skill approve triage");

    await bot.handleUpdate(privateMessage("/skill approve triage"));
    expect(skill.status).toBe("active");
    expect(api.texts("42").at(-1)).toContain("approved skill");

    await bot.handleUpdate(privateMessage("/skill off triage"));
    expect(skill.enabled).toBe(false);

    await bot.handleUpdate(privateMessage("/tools"));
    expect(api.texts("42").at(-1)).toContain("no authored tools yet");

    const tool: AuthoredTool = {
      id: "release_notes",
      name: "release_notes",
      title: "Release notes",
      description: "Render release notes.",
      parameters: { type: "object", properties: {} },
      spec: { kind: "template", template: "hello" },
      permissions: [],
      enabled: true,
      status: "pending",
      source: "agent",
      createdAt: now,
      updatedAt: now,
    };
    runtime.authoredTools.push(tool);
    await bot.handleUpdate(privateMessage("/tools"));
    expect(api.texts("42").at(-1)).toContain("template");
    expect(api.texts("42").at(-1)).toContain("/tool approve release_notes");

    await bot.handleUpdate(privateMessage("/tool approve release_notes"));
    expect(tool.status).toBe("active");
    expect(runtime.refreshedTools).toHaveLength(1);
  });

  it("drafts capabilities on /author", async () => {
    const { api, runtime, bot } = build();

    await bot.handleUpdate(privateMessage("/author"));
    expect(api.texts("42").at(-1)).toContain("no draft");

    runtime.authorOutcome = { kind: "skill", name: "release-checklist" };
    await bot.handleUpdate(privateMessage("/author"));
    expect(api.texts("42").at(-1)).toContain("drafted skill");
    expect(api.texts("42").at(-1)).toContain("/skill approve release-checklist");
  });

  it("rejects strangers, groups, and echoes the id in pairing mode", async () => {
    const allowed = build({ allowed: ["42"] });
    await allowed.bot.handleUpdate(
      privateMessage("hello", { userId: 43, username: "stranger" }),
    );
    expect(allowed.api.texts()).toEqual(["Not authorized."]);
    expect(allowed.runtime.executed).toHaveLength(0);

    const pairing = build({ allowed: [] });
    await pairing.bot.handleUpdate(
      privateMessage("hello", { userId: 77, username: "newbie" }),
    );
    expect(pairing.api.texts().at(-1)).toContain("Your Telegram user id: 77");
    expect(pairing.runtime.executed).toHaveLength(0);

    const group = build();
    const update = privateMessage("hello");
    update.message!.chat.type = "group";
    await group.bot.handleUpdate(update);
    expect(group.api.texts().at(-1)).toContain("direct messages");
    expect(group.runtime.executed).toHaveLength(0);
  });

  it("reports model and send failures without crashing", async () => {
    const { api, runtime, bot } = build();
    runtime.modelError = new Error("not installed");
    await bot.handleUpdate(privateMessage("/model nope"));
    expect(api.texts("42").at(-1)).toContain("not installed");

    api.failSend = new Error("network down");
    await expect(bot.handleUpdate(privateMessage("hello"))).resolves.toBeUndefined();
    expect(runtime.executed).toHaveLength(1);
  });

  it("installs the approval gateway while polling and denies after shutdown", async () => {
    const { api, runtime, bot } = build();
    api.updates = [privateMessage("hello")];
    api.blockAfterServe();

    const controller = new AbortController();
    const running = bot.run(controller.signal);
    await waitFor(() => runtime.executed.length === 1);
    expect(runtime.approvalGateways.length).toBeGreaterThan(0);

    controller.abort();
    await running;

    expect(runtime.approvalGateways.length).toBeGreaterThanOrEqual(2);
    expect(runtime.approvalGateways.at(-1)).not.toBe(runtime.approvalGateways[0]);
  });
});
