import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/application/config";
import { HandleUserMessage, type AgentDeps } from "../src/application/use-cases/chat/HandleUserMessage";
import type { AgentEvent } from "../src/domain/events";
import type { KnowledgeEntry } from "../src/domain/entities";
import { ContextAssembler } from "../src/domain/services/ContextAssembler";
import { ToolPolicy, type PolicyMode } from "../src/domain/services/ToolPolicy";
import { TTL_SECONDS } from "../src/domain/value-objects/Freshness";
import {
  FakeApprovalGateway,
  FakeInstructionStore,
  FakeKnowledgeLedger,
  FakeLearningStore,
  FakeMemoryStore,
  FakePageReader,
  FakeSearchProvider,
  FakeSessionStore,
  FakeTool,
  FakeToolbox,
  FakeTraceStore,
  NullEmbedder,
  ScriptedChatModel,
  type ScriptedTurn,
} from "./helpers/fakes";

const NOW = new Date("2026-11-01T12:00:00Z");
const clock = { now: () => NOW };

function buildDeps(options: {
  script: ScriptedTurn[];
  approval?: PolicyMode;
  maxSteps?: number;
  session?: FakeSessionStore;
  memory?: FakeMemoryStore;
  knowledge?: FakeKnowledgeLedger;
  search?: FakeSearchProvider;
  tools?: FakeTool[];
}) {
  const config = defaultConfig("/tmp/openarc-test");
  config.model.maxSteps = options.maxSteps ?? 6;
  config.tools.approval = options.approval ?? "dangerous";

  const chatModel = new ScriptedChatModel(options.script);
  const memory = options.memory ?? new FakeMemoryStore();
  const knowledge = options.knowledge ?? new FakeKnowledgeLedger();
  const search = options.search ?? new FakeSearchProvider();
  const sessions = options.session ?? new FakeSessionStore();
  const trace = new FakeTraceStore();
  const learning = new FakeLearningStore();
  const instructions = new FakeInstructionStore();
  const approvals = new FakeApprovalGateway();

  const toolbox = new FakeToolbox();
  for (const tool of options.tools ?? []) toolbox.register(tool);

  const deps: AgentDeps = {
    chatModel,
    embedder: new NullEmbedder(),
    memory,
    knowledge,
    search,
    reader: new FakePageReader(),
    toolbox,
    policy: new ToolPolicy({
      mode: config.tools.approval,
      workspaceRoot: config.paths.workspace,
      networkEnabled: true,
    }),
    assembler: new ContextAssembler(),
    sessions,
    trace,
    learning,
    instructions,
    skills: { index: async () => [] },
    approvals,
    clock,
    config,
    profile: { agentName: "Arc", userName: "Tester", persona: "test persona" },
    modelName: "qwen3:8b",
    numCtx: 8192,
  };

  return { deps, chatModel, memory, knowledge, search, sessions, trace, learning, instructions, approvals };
}

async function collect(agent: HandleUserMessage, text: string, sessionId = "s1"): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of agent.execute({ text, sessionId })) events.push(event);
  return events;
}

describe("agent loop", () => {
  it("answers a conversational turn without searching the web", async () => {
    const { deps, memory, search, sessions, trace, learning } = buildDeps({
      script: [{ text: "Hey! What are we working on?" }],
    });
    const agent = new HandleUserMessage(deps);

    const events = await collect(agent, "hello");

    const final = events.find((event) => event.type === "assistant.message");
    expect(final).toMatchObject({ type: "assistant.message", text: "Hey! What are we working on?" });
    expect(search.queries).toHaveLength(0);
    expect(memory.saved.map((entry) => entry.kind)).toContain("episode");
    expect(sessions.messages.get("s1")).toHaveLength(2);
    expect(trace.events.length).toBeGreaterThan(0);

    const context = events.find((event) => event.type === "context");
    if (context?.type === "context") expect(context.report.evidenceHits).toBe(0);

    expect(learning.turns).toHaveLength(1);
    expect(learning.turns[0]?.memoryIds.length).toBeGreaterThan(0);
    expect(learning.turns[0]?.knowledgeIds).toHaveLength(0);
  });

  it("injects enabled instructions for this session only", async () => {
    const { deps, chatModel, instructions, search } = buildDeps({
      script: [{ text: "Understood." }],
    });
    const base = { priority: 0, enabled: true, createdAt: NOW, updatedAt: NOW };
    instructions.items.push(
      { ...base, id: "g1", scope: "global", name: "Units", content: "Always use metric units." },
      {
        ...base,
        id: "s1rule",
        scope: "session",
        name: "Task",
        content: "This session is about SQLite debugging.",
        sessionId: "s1",
      },
      {
        ...base,
        id: "s2rule",
        scope: "session",
        name: "Other",
        content: "A rule from a different session.",
        sessionId: "s2",
      },
      { ...base, id: "off", scope: "global", name: "Off", content: "Disabled rule text.", enabled: false },
    );

    const agent = new HandleUserMessage(deps);
    await collect(agent, "hello");

    const system = chatModel.requests[0]?.messages[0]?.content ?? "";
    expect(system).toContain("Always use metric units.");
    expect(system).toContain("This session is about SQLite debugging.");
    expect(system).not.toContain("A rule from a different session.");
    expect(system).not.toContain("Disabled rule text.");
    expect(search.queries).toHaveLength(0);
  });

  it("grounds a factual question in a fetched source", async () => {
    const { deps, knowledge, search, learning } = buildDeps({
      script: [{ text: "The current version is 26 [1]." }],
    });
    const agent = new HandleUserMessage(deps);

    const events = await collect(agent, "what is the latest node.js version");

    expect(search.queries.length).toBe(1);
    expect(knowledge.entries.length).toBeGreaterThan(0);
    const retrieval = events.find((event) => event.type === "retrieval");
    expect(retrieval).toMatchObject({ didSearch: true });
    if (retrieval?.type === "retrieval") {
      expect(retrieval.sources[0]?.url).toBe("https://example.com/article");
    }

    const context = events.find((event) => event.type === "context");
    if (context?.type === "context") expect(context.report.evidenceHits).toBeGreaterThan(0);

    expect(learning.turns[0]?.knowledgeIds.length).toBeGreaterThan(0);
    expect(learning.turns[0]?.model).toBe("qwen3:8b");
  });

  it("reuses memory younger than 24 hours instead of searching again", async () => {
    const knowledge = new FakeKnowledgeLedger();
    const entry: KnowledgeEntry = {
      id: "k1",
      claim: "Node 26 is the current LTS release.",
      kind: "web_fact",
      sourceUrl: "https://nodejs.org",
      fetchedAt: new Date(NOW.getTime() - 3600_000),
      verifiedAt: new Date(NOW.getTime() - 3600_000),
      ttlSeconds: TTL_SECONDS.web_fact,
      confidence: 0.8,
      useCount: 0,
    };
    knowledge.searchResult = [{ entry, score: 0.88, fresh: true }];

    const { deps, search, chatModel } = buildDeps({
      script: [{ text: "Node 26 is the current LTS [1]." }],
      knowledge,
    });
    const agent = new HandleUserMessage(deps);

    await collect(agent, "what is the current node.js lts version");

    expect(search.queries).toHaveLength(0);
    const system = chatModel.requests[0]?.messages[0]?.content ?? "";
    expect(system).toContain("<evidence>");
    expect(system).toContain("verified 1h ago");
  });

  it("re-fetches when the only relevant memory is older than its TTL", async () => {
    const knowledge = new FakeKnowledgeLedger();
    const entry: KnowledgeEntry = {
      id: "k1",
      claim: "Node 24 was the LTS release.",
      kind: "web_fact",
      sourceUrl: "https://nodejs.org",
      fetchedAt: new Date(NOW.getTime() - 48 * 3600_000),
      verifiedAt: new Date(NOW.getTime() - 48 * 3600_000),
      ttlSeconds: TTL_SECONDS.web_fact,
      confidence: 0.8,
      useCount: 0,
    };
    knowledge.searchResult = [{ entry, score: 0.9, fresh: false }];

    const { deps, search, chatModel } = buildDeps({
      script: [{ text: "It changed; the current release is 26 [1]." }],
      knowledge,
    });
    const agent = new HandleUserMessage(deps);

    await collect(agent, "what is the current node.js lts version");

    expect(search.queries).toHaveLength(1);
    const system = chatModel.requests[0]?.messages[0]?.content ?? "";
    expect(system).toContain("verified just now");
  });

  it("runs a tool, feeds the result back, then answers", async () => {
    const tool = new FakeTool("fs_read", ["read"]);
    const { deps, chatModel } = buildDeps({
      script: [
        { text: "", calls: [{ id: "c1", name: "fs_read", args: { path: "notes.md" } }] },
        { text: "Your notes say hello." },
      ],
      tools: [tool],
    });
    const agent = new HandleUserMessage(deps);

    const events = await collect(agent, "read my notes");

    expect(tool.calls).toHaveLength(1);
    expect(events.some((event) => event.type === "tool.completed")).toBe(true);

    const followUp = chatModel.requests[1];
    const toolMessage = followUp?.messages.find((message) => message.role === "tool");
    expect(toolMessage?.content).toContain("fs_read ran");
    expect(toolMessage?.toolName).toBe("fs_read");

    const final = events.find((event) => event.type === "assistant.message");
    expect(final).toMatchObject({ text: "Your notes say hello." });
  });

  it("asks for approval before a write and respects a denial", async () => {
    const tool = new FakeTool("fs_write", ["write"]);
    const { deps } = buildDeps({
      script: [
        { text: "", calls: [{ id: "c1", name: "fs_write", args: { path: "notes.md", content: "x" } }] },
        { text: "I did not write the file." },
      ],
      tools: [tool],
    });
    const approvals = new FakeApprovalGateway("deny");
    deps.approvals = approvals;
    const agent = new HandleUserMessage(deps);

    const events = await collect(agent, "write x to notes.md");

    expect(approvals.requests).toHaveLength(1);
    expect(tool.calls).toHaveLength(0);

    const result = events.find((event) => event.type === "tool.completed");
    if (result?.type === "tool.completed") {
      expect(result.result.ok).toBe(false);
      expect(result.result.summary).toContain("denied");
    }
  });

  it("denies paths outside the workspace without asking", async () => {
    const tool = new FakeTool("fs_write", ["write"]);
    const { deps } = buildDeps({
      script: [
        { text: "", calls: [{ id: "c1", name: "fs_write", args: { path: "../../etc/passwd", content: "x" } }] },
        { text: "Blocked." },
      ],
      tools: [tool],
    });
    const agent = new HandleUserMessage(deps);

    const result = (await collect(agent, "write to etc")).find(
      (event) => event.type === "tool.completed",
    );

    expect(tool.calls).toHaveLength(0);
    if (result?.type === "tool.completed") {
      expect(result.result.summary).toContain("Blocked by policy");
    }
  });

  it("stops at the step limit instead of looping forever", async () => {
    const tool = new FakeTool("fs_read", ["read"]);
    const call = { id: "c1", name: "fs_read", args: { path: "a.md" } };
    const { deps } = buildDeps({
      script: [{ calls: [call] }, { calls: [call] }],
      maxSteps: 2,
      tools: [tool],
    });
    const agent = new HandleUserMessage(deps);

    const events = await collect(agent, "loop forever");

    expect(events.some((event) => event.type === "error" && event.hint === "step limit")).toBe(true);
    const completed = events.find((event) => event.type === "turn.completed");
    expect(completed).toMatchObject({ steps: 2 });
  });
});
