import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileAuthoringStore } from "../src/adapters/persistence/files/FileAuthoringStore";
import { buildAuthoredTool } from "../src/adapters/tools/AuthoredTools";
import { skillTools } from "../src/adapters/tools/SkillTools";
import { AuthorCapability } from "../src/application/use-cases/capabilities/AuthorCapability";
import { IdleAuthor } from "../src/application/use-cases/capabilities/IdleAuthor";
import {
  ManageCapabilities,
  RESERVED_TOOL_NAMES,
} from "../src/application/use-cases/capabilities/ManageCapabilities";
import { PolicyError, ToolError } from "../src/domain/errors";
import { ScriptedChatModel } from "./helpers/fakes";

const NOW = new Date("2026-11-04T10:00:00Z");
const clock = { now: () => NOW };
const context = {
  workspace: "/tmp/openarc-workspace",
  sessionId: "s1",
  signal: new AbortController().signal,
  now: NOW,
};

let dir: string | undefined;

function store(): FileAuthoringStore {
  dir = mkdtempSync(join(tmpdir(), "openarc-capabilities-"));
  return new FileAuthoringStore({
    home: dir,
    skills: join(dir, "skills"),
    tools: join(dir, "tools"),
  });
}

function manager(authoring = store(), maxPending = 8) {
  return { authoring, capabilities: new ManageCapabilities({ store: authoring, clock, maxPending }) };
}

function toolInput(overrides: Record<string, unknown> = {}) {
  return {
    name: "release_notes",
    title: "Release notes",
    description: "Render release notes for a version.",
    parameters: {
      type: "object",
      properties: {
        version: { type: "string", maxLength: 20 },
      },
      required: ["version"],
    },
    spec: {
      kind: "template",
      template: "Release {{version}} is ready.",
    },
    ...overrides,
  };
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("FileAuthoringStore", () => {
  it("round-trips a skill and promotes it out of pending", async () => {
    const authoring = store();
    const capabilities = new ManageCapabilities({ store: authoring, clock, maxPending: 8 });

    const created = await capabilities.proposeSkill({
      name: "deploy-checklist",
      description: "Use when deploying openarc.",
      content: "# Deploy\n\n1. Run tests.\n2. Restart the daemon.",
    });

    expect(created.status).toBe("pending");
    expect((await authoring.listSkills("pending")).map((skill) => skill.name)).toEqual([
      "deploy-checklist",
    ]);
    expect(await authoring.listSkills("active")).toEqual([]);

    const approved = await capabilities.approveSkill("deploy-checklist");
    expect(approved.status).toBe("active");
    expect(approved.approvedAt).toEqual(NOW);
    expect(await authoring.listSkills("pending")).toEqual([]);
    expect((await authoring.listSkills("active"))[0]?.content).toContain("Restart the daemon");

    const reread = await authoring.readSkill("deploy-checklist");
    expect(reread?.description).toBe("Use when deploying openarc.");
    expect(reread?.status).toBe("active");
  });

  it("persists the last authoring timestamp across store instances", async () => {
    const authoring = store();
    expect(await authoring.lastAuthoringRun()).toBeUndefined();

    await authoring.markAuthoringRun(NOW);

    const reopened = new FileAuthoringStore({
      home: dir as string,
      skills: join(dir as string, "skills"),
      tools: join(dir as string, "tools"),
    });
    expect(await reopened.lastAuthoringRun()).toEqual(NOW);
  });

  it("round-trips an authored tool with its spec and permissions", async () => {
    const authoring = store();
    const capabilities = new ManageCapabilities({ store: authoring, clock, maxPending: 8 });

    await capabilities.proposeTool(toolInput());
    const approved = await capabilities.approveTool("release_notes");

    expect(approved.permissions).toEqual([]);
    const reread = await authoring.readTool("release_notes");
    expect(reread?.status).toBe("active");
    expect(reread?.spec).toEqual({
      kind: "template",
      template: "Release {{version}} is ready.",
    });
  });
});

describe("ManageCapabilities", () => {
  it("keeps drafts out of the skill index until approved", async () => {
    const { capabilities } = manager();

    await capabilities.proposeSkill({
      name: "triage",
      description: "Use when triaging issues.",
      content: "Read the report, then classify it.",
    });

    expect(await capabilities.index()).toEqual([]);

    await capabilities.approveSkill("triage");
    expect(await capabilities.index()).toEqual([
      {
        name: "triage",
        description: "Use when triaging issues.",
        path: "skill://triage",
        enabled: true,
      },
    ]);

    await capabilities.setSkillEnabled("triage", false);
    expect(await capabilities.index()).toEqual([]);
  });

  it("rejects invalid names, duplicates, and built-in tool names", async () => {
    const { capabilities } = manager();
    const skill = {
      name: "valid-name",
      description: "Valid description.",
      content: "Do the thing carefully.",
    };

    await expect(capabilities.proposeSkill({ ...skill, name: "Bad Name" })).rejects.toBeInstanceOf(
      PolicyError,
    );
    await capabilities.proposeSkill(skill);
    await expect(capabilities.proposeSkill(skill)).rejects.toThrow(/already exists/i);
    await expect(
      capabilities.proposeTool(toolInput({ name: "web_search" })),
    ).rejects.toThrow(/built-in/i);
    expect(RESERVED_TOOL_NAMES.has("web_search")).toBe(true);
  });

  it("validates tool parameters and declarative specs", async () => {
    const { capabilities } = manager();

    await expect(
      capabilities.proposeTool(
        toolInput({
          name: "bad_kind",
          spec: { kind: "shell", command: "rm -rf /" },
        }),
      ),
    ).rejects.toThrow(/Unknown tool kind/i);

    await expect(
      capabilities.proposeTool(
        toolInput({
          name: "plain_http",
          spec: { kind: "http_get", url: "http://example.com/data" },
        }),
      ),
    ).rejects.toThrow(/https/i);

    await expect(
      capabilities.proposeTool(
        toolInput({
          name: "localhost",
          spec: { kind: "http_get", url: "https://127.0.0.1/data" },
        }),
      ),
    ).rejects.toThrow(/private or loopback/i);

    await expect(
      capabilities.proposeTool(
        toolInput({
          name: "ipv6_loopback",
          spec: { kind: "http_get", url: "https://[::1]/data" },
        }),
      ),
    ).rejects.toThrow(/private or loopback/i);

    await expect(
      capabilities.proposeTool(
        toolInput({
          name: "metadata",
          spec: { kind: "http_get", url: "https://metadata.google.internal/computeMetadata" },
        }),
      ),
    ).rejects.toThrow(/private or loopback/i);

    await expect(
      capabilities.proposeTool(
        toolInput({
          name: "escape",
          spec: { kind: "workspace_read", path: "../secrets.txt" },
        }),
      ),
    ).rejects.toThrow(/inside the workspace/i);

    await expect(
      capabilities.proposeTool(
        toolInput({
          name: "undeclared",
          spec: { kind: "template", template: "Hello {{missing}}" },
        }),
      ),
    ).rejects.toThrow(/undeclared parameter/i);

    await expect(
      capabilities.proposeTool(
        toolInput({
          name: "bad_param",
          parameters: { type: "object", properties: { item: { type: "array" } } },
        }),
      ),
    ).rejects.toThrow(/unsupported type/i);
  });

  it("caps the number of pending proposals", async () => {
    const { capabilities } = manager(store(), 1);
    await capabilities.proposeSkill({
      name: "first",
      description: "First proposal.",
      content: "Do the first thing.",
    });

    await expect(
      capabilities.proposeSkill({
        name: "second",
        description: "Second proposal.",
        content: "Do the second thing.",
      }),
    ).rejects.toThrow(/pending proposal/i);
  });

  it("removes and rejects drafts without activating them", async () => {
    const { capabilities, authoring } = manager();
    await capabilities.proposeSkill({
      name: "reject-me",
      description: "Will be rejected.",
      content: "Never used.",
    });
    await capabilities.proposeTool(toolInput({ name: "remove_me" }));

    await capabilities.rejectSkill("reject-me");
    await capabilities.removeTool("remove_me");

    expect(await authoring.listSkills()).toEqual([]);
    expect(await authoring.listTools()).toEqual([]);
  });
});

describe("authored tools", () => {
  it("renders a template with declared arguments", async () => {
    const { capabilities, authoring } = manager();
    await capabilities.proposeTool(toolInput());
    const approved = await capabilities.approveTool("release_notes");
    const tool = buildAuthoredTool(approved);

    expect(tool.manifest.permissions).toEqual([]);
    expect(tool.parse({ version: "1.2.0" })).toEqual({ version: "1.2.0" });
    const result = await tool.execute({ version: "1.2.0" }, context);
    expect(result.summary).toBe("Release 1.2.0 is ready.");
    expect(await authoring.readTool("release_notes")).toBeDefined();
  });

  it("enforces required arguments and declared limits", async () => {
    const { capabilities } = manager();
    await capabilities.proposeTool(toolInput());
    const tool = buildAuthoredTool(await capabilities.approveTool("release_notes"));

    await expect(tool.execute({}, context)).rejects.toBeInstanceOf(ToolError);
    await expect(tool.execute({ version: "x".repeat(21) }, context)).rejects.toThrow(/longer/i);
  });

  it("fetches https through the injected client and reports the status", async () => {
    const { capabilities } = manager();
    await capabilities.proposeTool(
      toolInput({
        name: "status_page",
        description: "Fetch a public status endpoint.",
        parameters: { type: "object", properties: {}, required: [] },
        spec: { kind: "http_get", url: "https://example.com/status" },
      }),
    );
    const approved = await capabilities.approveTool("status_page");
    const calls: string[] = [];
    const tool = buildAuthoredTool(
      { ...approved, permissions: [] },
      {
        fetch: async (url) => {
          calls.push(url);
          return new Response("all good", { status: 200 });
        },
      },
    );

    expect(tool.manifest.permissions).toEqual(["network"]);
    const result = await tool.execute({}, context);
    expect(calls).toEqual(["https://example.com/status"]);
    expect(result.summary).toContain("200 https://example.com/status");
    expect(result.summary).toContain("all good");
  });

  it("rejects redirects into private addresses", async () => {
    const { capabilities } = manager();
    await capabilities.proposeTool(
      toolInput({
        name: "redirect_check",
        description: "Fetch a public endpoint.",
        parameters: { type: "object", properties: {}, required: [] },
        spec: { kind: "http_get", url: "https://example.com/start" },
      }),
    );
    const approved = await capabilities.approveTool("redirect_check");
    const tool = buildAuthoredTool(approved, {
      fetch: async () =>
        new Response("", {
          status: 302,
          headers: { location: "https://127.0.0.1/admin" },
        }),
    });

    await expect(tool.execute({}, context)).rejects.toThrow(/private or loopback/i);
  });

  it("reads a relative file from the workspace", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "openarc-workspace-"));
    mkdirSync(join(workspace, "reports"));
    writeFileSync(join(workspace, "reports", "weekly.md"), "All green.", "utf8");
    const { capabilities } = manager();
    await capabilities.proposeTool(
      toolInput({
        name: "read_weekly_report",
        description: "Read the weekly report.",
        parameters: {
          type: "object",
          properties: { name: { type: "string", maxLength: 20 } },
          required: ["name"],
        },
        spec: { kind: "workspace_read", path: "reports/{{name}}.md" },
      }),
    );
    const tool = buildAuthoredTool(await capabilities.approveTool("read_weekly_report"));

    try {
      const result = await tool.execute({ name: "weekly" }, { ...context, workspace });
      expect(result.summary).toBe("All green.");
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("refuses to escape the workspace at read time", async () => {
    const { capabilities } = manager();
    await capabilities.proposeTool(
      toolInput({
        name: "read_report",
        description: "Read a report from the workspace.",
        parameters: {
          type: "object",
          properties: { name: { type: "string" } },
          required: ["name"],
        },
        spec: { kind: "workspace_read", path: "reports/{{name}}.md" },
      }),
    );
    const approved = await capabilities.approveTool("read_report");
    const tool = buildAuthoredTool(approved);

    await expect(tool.execute({ name: "../../etc/passwd" }, context)).rejects.toBeInstanceOf(
      ToolError,
    );
  });
});

describe("skill tools", () => {
  it("reads only approved, enabled skills", async () => {
    const { capabilities } = manager();
    await capabilities.proposeSkill({
      name: "triage",
      description: "Use when triaging issues.",
      content: "Read the report, then classify it.",
    });

    const [read] = skillTools({ readActive: (name) => capabilities.readActive(name) });
    const tool = read as NonNullable<typeof read>;
    await expect(tool.execute({ name: "triage" }, context)).rejects.toThrow(/No approved skill/i);

    await capabilities.approveSkill("triage");
    const result = await tool.execute({ name: "triage" }, context);
    expect(result.summary).toContain("Read the report");
  });
});

describe("AuthorCapability", () => {
  it("parses a skill proposal into a pending draft", async () => {
    const { capabilities, authoring } = manager();
    const created: Array<Record<string, unknown>> = [];
    const model = new ScriptedChatModel([
      {
        text: '{"skill":{"name":"release-checklist","description":"Use when releasing.","content":"1. Test. 2. Ship."}}',
      },
    ]);
    const author = new AuthorCapability({
      chatModel: model,
      getModel: () => ({ name: "fake", numCtx: 8192 }),
      temperature: 0.7,
      keepAlive: "5m",
      capabilities: {
        pendingCount: () => capabilities.pendingCount(),
        listSkills: () => capabilities.listSkills(),
        listTools: () => capabilities.listTools(),
        proposeSkill: (input) => {
          created.push(input);
          return capabilities.proposeSkill(input);
        },
        proposeTool: (input) => {
          created.push(input);
          return capabilities.proposeTool(input);
        },
      },
      memory: { searchByText: async () => [] } as never,
      clock,
      maxPending: 8,
    });

    const outcome = await author.propose();

    expect(outcome).toEqual({ kind: "skill", name: "release-checklist" });
    expect(created).toHaveLength(1);
    expect(await authoring.listSkills("pending")).toHaveLength(1);
    expect(model.requests[0]?.temperature).toBe(0.4);
    expect(model.requests[0]?.format).toBe("json");
  });

  it("does not save a proposal that repeats an example placeholder", async () => {
    const { capabilities, authoring } = manager();
    const model = new ScriptedChatModel([
      { text: '{"skill":{"name":"slug","description":"when to use it","content":"markdown steps"}}' },
    ]);
    const author = new AuthorCapability({
      chatModel: model,
      getModel: () => ({ name: "fake", numCtx: 8192 }),
      temperature: 0.4,
      keepAlive: "5m",
      capabilities,
      memory: { searchByText: async () => [] } as never,
      clock,
      maxPending: 8,
    });

    const outcome = await author.propose();
    expect(outcome).toMatchObject({ kind: "skipped" });
    expect(await authoring.listSkills()).toEqual([]);
  });

  it("returns skip reasons without saving anything", async () => {
    const { capabilities, authoring } = manager();
    const model = new ScriptedChatModel([{ text: '{"skip":"nothing recurring yet"}' }]);
    const author = new AuthorCapability({
      chatModel: model,
      getModel: () => ({ name: "fake", numCtx: 8192 }),
      temperature: 0.4,
      keepAlive: "5m",
      capabilities,
      memory: { searchByText: async () => [] } as never,
      clock,
      maxPending: 8,
    });

    const outcome = await author.propose();
    expect(outcome).toEqual({ kind: "skipped", reason: "nothing recurring yet" });
    expect(await authoring.listSkills()).toEqual([]);
  });
});

describe("IdleAuthor", () => {
  function idle(options: Partial<{ enabled: boolean; idleMinutes: number; intervalHours: number }> = {}) {
    let lastRun: Date | undefined;
    const marks: Date[] = [];
    const runs: string[] = [];
    const author = {
      propose: async () => {
        runs.push("propose");
        return { kind: "skipped" as const, reason: "nothing yet" };
      },
    };
    const idleAuthor = new IdleAuthor({
      author: author as never,
      store: {
        lastAuthoringRun: async () => lastRun,
        markAuthoringRun: async (at: Date) => {
          lastRun = at;
          marks.push(at);
        },
      },
      clock,
      log: () => {},
      options: { enabled: true, idleMinutes: 30, intervalHours: 24, ...options },
    });
    return { idleAuthor, runs, marks, setLastRun: (at: Date) => (lastRun = at) };
  }

  it("does nothing when authoring is disabled or the agent is busy", async () => {
    const disabled = idle({ enabled: false });
    expect(await disabled.idleAuthor.maybeRun(NOW, new Date(0))).toBeUndefined();
    expect(disabled.runs).toEqual([]);

    const busy = idle();
    const recent = new Date(NOW.getTime() - 5 * 60_000);
    expect(await busy.idleAuthor.maybeRun(NOW, recent)).toBeUndefined();
    expect(busy.runs).toEqual([]);
  });

  it("runs once per interval and records the attempt first", async () => {
    const state = idle();
    const lastActivity = new Date(NOW.getTime() - 60 * 60_000);

    const outcome = await state.idleAuthor.maybeRun(NOW, lastActivity);
    expect(outcome).toEqual({ kind: "skipped", reason: "nothing yet" });
    expect(state.runs).toEqual(["propose"]);
    expect(state.marks).toEqual([NOW]);

    expect(await state.idleAuthor.maybeRun(NOW, lastActivity)).toBeUndefined();
    expect(state.runs).toEqual(["propose"]);
  });

  it("logs failures without throwing", async () => {
    const logs: string[] = [];
    const idleAuthor = new IdleAuthor({
      author: {
        propose: async () => {
          throw new Error("model down");
        },
      } as never,
      store: { lastAuthoringRun: async () => undefined, markAuthoringRun: async () => {} },
      clock,
      log: (line) => logs.push(line),
      options: { enabled: true, idleMinutes: 1, intervalHours: 24 },
    });

    expect(await idleAuthor.maybeRun(NOW, new Date(0))).toBeUndefined();
    expect(logs[0]).toContain("authoring failed");
  });
});
