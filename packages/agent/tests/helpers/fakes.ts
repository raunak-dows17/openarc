import type {
  AgentProfile,
  FeedbackRating,
  InstructionScope,
  InstructionSet,
  Job,
  JobRun,
  JobStatus,
  KnowledgeEntry,
  Memory,
  Message,
  ModelSpec,
  ModelStat,
  Persona,
  ProfileState,
  SessionSummary,
  ToolCall,
  ToolManifest,
  ToolResult,
  TurnRecord,
} from "../../src/domain/entities";
import type { ChatChunk, ChatModel, ChatRequest, Embedder } from "../../src/domain/ports/chat";
import type { KnowledgeHit, KnowledgeLedger, MemoryStore } from "../../src/domain/ports/memory";
import type {
  ApprovalDecision,
  ApprovalGateway,
  ApprovalRequest,
  InstructionStore,
  JobStore,
  LearningStore,
  PageReader,
  ProfileStore,
  SearchProvider,
  SessionStore,
  Tool,
  Toolbox,
  ToolContext,
  TraceStore,
} from "../../src/domain/ports/platform";
import type { SearchResult } from "../../src/domain/entities";

/** A scripted chat model: each chat() call consumes the next script entry. */
export type ScriptedTurn =
  | { text: string; calls?: ToolCall[] }
  | { text?: string; calls: ToolCall[] };

export class ScriptedChatModel implements ChatModel {
  readonly id = "scripted";
  readonly requests: ChatRequest[] = [];
  private readonly script: ScriptedTurn[];

  constructor(script: ScriptedTurn[]) {
    this.script = [...script];
  }

  async describe(model: string): Promise<ModelSpec> {
    return {
      name: model,
      sizeBytes: 5 * 1024 ** 3,
      contextLength: 8192,
      layers: 36,
      kvHeads: 8,
      headDim: 128,
    };
  }

  async *chat(request: ChatRequest): AsyncIterable<ChatChunk> {
    this.requests.push(request);
    const turn = this.script.shift();
    if (!turn) throw new Error("script exhausted");
    if (turn.text) yield { type: "text", text: turn.text };
    if (turn.calls && turn.calls.length > 0) {
      yield { type: "tool_calls", calls: turn.calls };
    }
    yield { type: "usage", usage: { promptTokens: 100, completionTokens: 20 } };
  }
}

export class NullEmbedder implements Embedder {
  readonly model = "null-embed";
  readonly dimensions = 4;

  async available(): Promise<boolean> {
    return true;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map((text) => Float32Array.from([text.length % 7, 1, 0, 0]));
  }
}

export class FakeMemoryStore implements MemoryStore {
  readonly saved: Memory[] = [];
  readonly used: string[][] = [];
  readonly adjustments: Array<{ ids: string[]; delta: { importance: number; confidence: number } }> = [];

  async save(memory: Memory): Promise<void> {
    this.saved.push(memory);
  }

  async searchByText(): Promise<Memory[]> {
    return [];
  }

  async searchByVector(): Promise<Memory[]> {
    return [];
  }

  async markUsed(ids: string[]): Promise<void> {
    this.used.push(ids);
  }

  async adjust(ids: string[], delta: { importance: number; confidence: number }): Promise<void> {
    this.adjustments.push({ ids, delta });
  }

  async list(): Promise<Memory[]> {
    return [...this.saved];
  }

  async delete(): Promise<void> {}

  async stats(): Promise<{ count: number; byKind: Record<Memory["kind"], number> }> {
    return {
      count: this.saved.length,
      byKind: { episode: 0, fact: 0, preference: 0, procedure: 0, insight: 0, error: 0 },
    };
  }
}

export class FakeKnowledgeLedger implements KnowledgeLedger {
  readonly entries: KnowledgeEntry[] = [];
  readonly confidenceAdjustments: Array<{ ids: string[]; delta: number }> = [];
  searchResult: KnowledgeHit[] = [];
  searchCalls = 0;

  async upsert(entry: KnowledgeEntry): Promise<void> {
    this.entries.push(entry);
  }

  async search(): Promise<KnowledgeHit[]> {
    this.searchCalls += 1;
    return this.searchResult;
  }

  async byUrl(url: string): Promise<KnowledgeEntry | undefined> {
    return this.entries.find((entry) => entry.sourceUrl === url);
  }

  async supersede(): Promise<void> {}

  async markUsed(): Promise<void> {}

  async adjustConfidence(ids: string[], delta: number): Promise<void> {
    this.confidenceAdjustments.push({ ids, delta });
  }

  async stale(): Promise<KnowledgeEntry[]> {
    return [];
  }

  async list(limit: number): Promise<KnowledgeEntry[]> {
    return this.entries.slice(0, limit);
  }

  async stats(): Promise<{ count: number; fresh: number; stale: number }> {
    return { count: this.entries.length, fresh: this.entries.length, stale: 0 };
  }
}

export class FakeSearchProvider implements SearchProvider {
  readonly name = "fake-search";
  readonly queries: string[] = [];
  results: SearchResult[] = [
    {
      title: "Example source",
      url: "https://example.com/article",
      snippet: "A concrete, verifiable claim.",
      provider: "fake-search",
    },
  ];

  async search(query: string): Promise<SearchResult[]> {
    this.queries.push(query);
    return this.results;
  }
}

export class FakePageReader implements PageReader {
  async read(url: string) {
    return {
      url,
      title: "Example source",
      markdown: "This is a long enough page body. ".repeat(20),
      fetchedAt: new Date(),
      truncated: false,
    };
  }
}

export class FakeSessionStore implements SessionStore {
  readonly messages = new Map<string, Message[]>();
  readonly channels = new Map<string, string>();
  readonly titles = new Map<string, string>();
  private counter = 0;

  constructor(private readonly uniqueIds = false) {}

  newSessionId(): string {
    if (!this.uniqueIds) return "session-test";
    this.counter += 1;
    return `session-test-${this.counter}`;
  }

  async appendMessage(sessionId: string, message: Message): Promise<void> {
    const list = this.messages.get(sessionId) ?? [];
    list.push(message);
    this.messages.set(sessionId, list);
    if (message.role === "user" && !this.titles.has(sessionId)) {
      const title = message.content.replace(/\s+/g, " ").trim().slice(0, 72);
      if (title) this.titles.set(sessionId, title);
    }
  }

  async recentMessages(sessionId: string): Promise<Message[]> {
    return [...(this.messages.get(sessionId) ?? [])];
  }

  async listSessions(limit: number): Promise<SessionSummary[]> {
    return [...this.messages.entries()]
      .slice(0, limit)
      .map(([id, messages]) => ({
        id,
        messageCount: messages.length,
        createdAt: messages[0]?.createdAt ?? new Date(0),
        updatedAt: messages[messages.length - 1]?.createdAt ?? new Date(0),
        ...(this.titles.has(id) ? { title: this.titles.get(id) } : {}),
      }));
  }

  async listMessages(sessionId: string, limit = 500): Promise<Message[]> {
    return (this.messages.get(sessionId) ?? []).slice(0, limit);
  }

  async renameSession(sessionId: string, title: string): Promise<void> {
    this.titles.set(sessionId, title);
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.messages.delete(sessionId);
    this.titles.delete(sessionId);
  }

  async sessionForChannel(channel: string, key: string): Promise<string | undefined> {
    return this.channels.get(`${channel}:${key}`);
  }

  async setSessionForChannel(
    channel: string,
    key: string,
    sessionId: string,
    _at: Date,
  ): Promise<void> {
    this.channels.set(`${channel}:${key}`, sessionId);
  }
}

export class FakeTraceStore implements TraceStore {
  readonly events: unknown[] = [];

  async append(_sessionId: string, event: unknown): Promise<void> {
    this.events.push(event);
  }
}

export class FakeLearningStore implements LearningStore {
  readonly turns: TurnRecord[] = [];
  readonly modelOutcomes: Array<{ model: string; win: boolean; at: Date }> = [];

  async recordTurn(turn: TurnRecord): Promise<void> {
    this.turns.push(turn);
  }

  async byId(turnId: string): Promise<TurnRecord | undefined> {
    return this.turns.find((turn) => turn.id === turnId);
  }

  async lastTurn(sessionId: string): Promise<TurnRecord | undefined> {
    return [...this.turns].reverse().find((turn) => turn.sessionId === sessionId);
  }

  async rateTurn(
    turnId: string,
    rating: FeedbackRating,
    note: string | undefined,
    at: Date,
  ): Promise<boolean> {
    const turn = this.turns.find((entry) => entry.id === turnId);
    if (!turn || turn.rating) return false;
    turn.rating = rating;
    if (note) turn.note = note;
    turn.ratedAt = at;
    return true;
  }

  async recordModelOutcome(model: string, outcome: { win: boolean }, at: Date): Promise<void> {
    this.modelOutcomes.push({ model, win: outcome.win, at });
  }

  async modelStats(): Promise<ModelStat[]> {
    const byModel = new Map<string, { tasks: number; wins: number; updatedAt: Date }>();
    for (const outcome of this.modelOutcomes) {
      const current = byModel.get(outcome.model) ?? { tasks: 0, wins: 0, updatedAt: outcome.at };
      current.tasks += 1;
      if (outcome.win) current.wins += 1;
      current.updatedAt = outcome.at;
      byModel.set(outcome.model, current);
    }
    return [...byModel.entries()].map(([model, stat]) => ({
      model,
      tasks: stat.tasks,
      wins: stat.wins,
      toolPassRate: 0,
      updatedAt: stat.updatedAt,
    }));
  }

  async feedbackStats(): Promise<{ good: number; bad: number; unrated: number }> {
    return {
      good: this.turns.filter((turn) => turn.rating === "good").length,
      bad: this.turns.filter((turn) => turn.rating === "bad").length,
      unrated: this.turns.filter((turn) => !turn.rating).length,
    };
  }
}

export class FakeApprovalGateway implements ApprovalGateway {
  readonly requests: ApprovalRequest[] = [];

  constructor(private readonly decision: ApprovalDecision = "approve") {}

  async request(request: ApprovalRequest): Promise<ApprovalDecision> {
    this.requests.push(request);
    return this.decision;
  }
}

function sortInstructions(items: InstructionSet[]): InstructionSet[] {
  return [...items].sort(
    (a, b) => b.priority - a.priority || a.name.localeCompare(b.name),
  );
}

export class FakeInstructionStore implements InstructionStore {
  readonly items: InstructionSet[] = [];

  async list(options?: { scope?: InstructionScope; sessionId?: string }): Promise<InstructionSet[]> {
    let items = [...this.items];
    if (options?.scope) items = items.filter((item) => item.scope === options.scope);
    if (options?.scope === "session" && options.sessionId) {
      items = items.filter((item) => item.sessionId === options.sessionId);
    }
    return sortInstructions(items);
  }

  async listForSession(sessionId: string): Promise<InstructionSet[]> {
    const items = this.items.filter(
      (item) => item.scope !== "session" || item.sessionId === sessionId,
    );
    return sortInstructions(items);
  }

  async save(instruction: InstructionSet): Promise<void> {
    const index = this.items.findIndex((item) => item.id === instruction.id);
    if (index >= 0) this.items[index] = instruction;
    else this.items.push(instruction);
  }

  async setEnabled(id: string, enabled: boolean, at: Date): Promise<void> {
    const item = this.items.find((entry) => entry.id === id);
    if (item) {
      item.enabled = enabled;
      item.updatedAt = at;
    }
  }

  async delete(id: string): Promise<void> {
    const index = this.items.findIndex((item) => item.id === id);
    if (index >= 0) this.items.splice(index, 1);
  }
}

export class FakeProfileStore implements ProfileStore {
  profile: AgentProfile | undefined;
  activePersonaId: string | undefined;
  readonly personas: Persona[] = [];

  async ensure(seed: AgentProfile, at: Date): Promise<ProfileState> {
    if (!this.profile) {
      const persona: Persona = {
        id: "persona-default",
        name: "Default",
        prompt: seed.persona,
        createdAt: at,
        updatedAt: at,
      };
      this.personas.push(persona);
      this.activePersonaId = persona.id;
      this.profile = { ...seed };
    }
    const state = await this.get();
    if (!state) throw new Error("profile seed failed");
    return state;
  }

  async get(): Promise<ProfileState | undefined> {
    if (!this.profile || !this.activePersonaId) return undefined;
    const persona = this.personas.find((entry) => entry.id === this.activePersonaId);
    if (!persona) return undefined;
    return {
      profile: { ...this.profile, persona: persona.prompt },
      activePersonaId: persona.id,
    };
  }

  async save(profile: AgentProfile): Promise<void> {
    this.profile = { ...profile };
  }

  async listPersonas(): Promise<Persona[]> {
    return [...this.personas].sort((a, b) => a.name.localeCompare(b.name));
  }

  async persona(idOrName: string): Promise<Persona | undefined> {
    return (
      this.personas.find((entry) => entry.id === idOrName) ??
      this.personas.find((entry) => entry.name.toLowerCase() === idOrName.toLowerCase())
    );
  }

  async savePersona(persona: Persona): Promise<void> {
    const index = this.personas.findIndex((entry) => entry.id === persona.id);
    if (index >= 0) this.personas[index] = persona;
    else this.personas.push(persona);
  }

  async deletePersona(id: string): Promise<void> {
    const index = this.personas.findIndex((entry) => entry.id === id);
    if (index >= 0) this.personas.splice(index, 1);
  }

  async setActivePersona(personaId: string): Promise<void> {
    this.activePersonaId = personaId;
  }
}

export class FakeTool implements Tool {
  readonly manifest: ToolManifest;
  readonly calls: unknown[] = [];

  constructor(
    name: string,
    permissions: ToolManifest["permissions"] = ["read"],
    private readonly result: ToolResult = {
      callId: "",
      name,
      ok: true,
      summary: `${name} ran`,
      durationMs: 0,
    },
  ) {
    this.manifest = {
      name,
      title: name,
      description: `${name} test tool`,
      parameters: { type: "object", properties: {} },
      permissions,
      timeoutMs: 5000,
      maxOutputChars: 2000,
    };
  }

  parse(input: unknown): unknown {
    return input;
  }

  async execute(input: unknown, _context: ToolContext): Promise<ToolResult> {
    this.calls.push(input);
    return { ...this.result, callId: "" };
  }
}

export class FakeToolbox implements Toolbox {
  readonly tools = new Map<string, Tool>();

  register(tool: Tool): void {
    this.tools.set(tool.manifest.name, tool);
  }

  list(): ToolManifest[] {
    return [...this.tools.values()].map((tool) => tool.manifest);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  async run(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const tool = this.get(call.name);
    if (!tool) throw new Error(`unknown tool ${call.name}`);
    return tool.execute(call.args, context);
  }
}

export class FakeJobStore implements JobStore {
  readonly jobs: Job[] = [];
  readonly runsById: JobRun[] = [];

  async save(job: Job): Promise<void> {
    const index = this.jobs.findIndex((entry) => entry.id === job.id);
    if (index >= 0) this.jobs[index] = { ...job };
    else this.jobs.push({ ...job });
  }

  async byIdOrName(reference: string): Promise<Job | undefined> {
    return (
      this.jobs.find((job) => job.id === reference) ??
      this.jobs.find((job) => job.name.toLowerCase() === reference.toLowerCase())
    );
  }

  async list(): Promise<Job[]> {
    return [...this.jobs].sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      const aNext = a.nextRunAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const bNext = b.nextRunAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      return aNext - bNext || a.name.localeCompare(b.name);
    });
  }

  async dueAt(now: Date): Promise<Job[]> {
    return (await this.list()).filter(
      (job) => job.enabled && job.nextRunAt !== undefined && job.nextRunAt.getTime() <= now.getTime(),
    );
  }

  async delete(id: string): Promise<void> {
    const index = this.jobs.findIndex((job) => job.id === id);
    if (index >= 0) this.jobs.splice(index, 1);
    for (let i = this.runsById.length - 1; i >= 0; i -= 1) {
      if (this.runsById[i]?.jobId === id) this.runsById.splice(i, 1);
    }
  }

  async recordRun(run: JobRun): Promise<void> {
    this.runsById.push({ ...run });
  }

  async finishRun(
    runId: string,
    status: Exclude<JobStatus, "running">,
    output: string | undefined,
    error: string | undefined,
    at: Date,
  ): Promise<void> {
    const run = this.runsById.find((entry) => entry.id === runId);
    if (!run) return;
    run.status = status;
    run.output = output;
    run.error = error;
    run.finishedAt = at;
  }

  async markResult(
    jobId: string,
    status: Exclude<JobStatus, "running">,
    error: string | undefined,
    at: Date,
  ): Promise<void> {
    const job = this.jobs.find((entry) => entry.id === jobId);
    if (!job) return;
    job.lastStatus = status;
    job.lastError = error;
    job.updatedAt = at;
  }

  async markRun(jobId: string, startedAt: Date, at: Date): Promise<void> {
    const job = this.jobs.find((entry) => entry.id === jobId);
    if (!job) return;
    job.runCount += 1;
    job.lastRunAt = startedAt;
    job.updatedAt = at;
  }

  async runs(jobId: string, limit: number): Promise<JobRun[]> {
    return this.runsById
      .filter((run) => run.jobId === jobId)
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      .slice(0, limit);
  }

  async recoverRunning(at: Date): Promise<number> {
    let count = 0;
    const jobIds = new Set<string>();
    for (const run of this.runsById) {
      if (run.status !== "running") continue;
      jobIds.add(run.jobId);
      run.status = "error";
      run.error = run.error ?? "interrupted: daemon stopped";
      run.finishedAt = at;
      count += 1;
    }
    for (const job of this.jobs) {
      if (!jobIds.has(job.id)) continue;
      job.lastStatus = "error";
      job.lastError = job.lastError ?? "interrupted: daemon stopped";
      job.updatedAt = at;
    }
    return count;
  }
}
