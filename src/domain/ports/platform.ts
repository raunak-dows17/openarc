import type {
  AgentProfile,
  AuthoredTool,
  CapabilityStatus,
  CreatorProfile,
  FeedbackRating,
  InstructionScope,
  InstructionSet,
  Job,
  JobRun,
  JobStatus,
  Message,
  ModelStat,
  PageContent,
  Persona,
  ProfileState,
  SearchResult,
  SessionSummary,
  Skill,
  SkillIndexEntry,
  ToolCall,
  ToolManifest,
  ToolResult,
  TurnRecord,
} from "../entities";

export interface SearchProvider {
  readonly name: string;
  search(query: string, options?: { limit?: number; signal?: AbortSignal }): Promise<SearchResult[]>;
}

export interface PageReader {
  read(url: string, options?: { signal?: AbortSignal }): Promise<PageContent>;
}

export interface ShellResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export interface ShellRunner {
  run(
    command: string,
    options: { cwd: string; timeoutMs: number; signal?: AbortSignal },
  ): Promise<ShellResult>;
}

export interface Workspace {
  readonly root: string;
  read(path: string, options?: { offset?: number; limit?: number }): Promise<string>;
  write(path: string, content: string): Promise<{ bytes: number; path: string }>;
  edit(path: string, oldText: string, newText: string): Promise<{ replacements: number; path: string }>;
  list(pattern: string, limit?: number): Promise<string[]>;
  grep(pattern: string, options?: { glob?: string; limit?: number }): Promise<string[]>;
}

export interface Clock {
  now(): Date;
}

export interface ProfileStore {
  /** Loads the persisted identity, seeding it from `seed` on first run. */
  ensure(seed: AgentProfile, at: Date): Promise<ProfileState>;
  get(): Promise<ProfileState | undefined>;
  /** Writes agent/user names. The persona comes from the active persona row. */
  save(profile: AgentProfile, at: Date): Promise<void>;
  listPersonas(): Promise<Persona[]>;
  persona(idOrName: string): Promise<Persona | undefined>;
  savePersona(persona: Persona): Promise<void>;
  deletePersona(id: string): Promise<void>;
  setActivePersona(personaId: string, at: Date): Promise<void>;
}

/** Creator profiles live in SQLite; the active profile is the Studio's context. */
export interface CreatorProfileStore {
  list(): Promise<CreatorProfile[]>;
  active(): Promise<CreatorProfile | undefined>;
  save(profile: CreatorProfile): Promise<void>;
  setActive(id: string, at: Date): Promise<void>;
  delete(id: string): Promise<void>;
}

export interface InstructionStore {
  /** Order: priority desc, then name. */
  list(options?: { scope?: InstructionScope; sessionId?: string }): Promise<InstructionSet[]>;
  /** Global + agent instructions plus session instructions for this session. */
  listForSession(sessionId: string): Promise<InstructionSet[]>;
  save(instruction: InstructionSet): Promise<void>;
  setEnabled(id: string, enabled: boolean, at: Date): Promise<void>;
  delete(id: string): Promise<void>;
}

export interface JobStore {
  save(job: Job): Promise<void>;
  byIdOrName(reference: string): Promise<Job | undefined>;
  list(): Promise<Job[]>;
  /** Enabled jobs whose next run is at or before `now`. */
  dueAt(now: Date): Promise<Job[]>;
  delete(id: string): Promise<void>;
  recordRun(run: JobRun): Promise<void>;
  finishRun(
    runId: string,
    status: Exclude<JobStatus, "running">,
    output: string | undefined,
    error: string | undefined,
    at: Date,
  ): Promise<void>;
  markResult(jobId: string, status: Exclude<JobStatus, "running">, error: string | undefined, at: Date): Promise<void>;
  /** Bumps the run counter and records when this attempt started. */
  markRun(jobId: string, startedAt: Date, at: Date): Promise<void>;
  runs(jobId: string, limit: number): Promise<JobRun[]>;
  /** Marks runs left "running" by a previous daemon as failed. */
  recoverRunning(at: Date): Promise<number>;
}

export interface TraceStore {
  append(sessionId: string, event: unknown): Promise<void>;
}

export interface LearningStore {
  recordTurn(turn: TurnRecord): Promise<void>;
  byId(turnId: string): Promise<TurnRecord | undefined>;
  lastTurn(sessionId: string): Promise<TurnRecord | undefined>;
  /** Returns false when the turn was already rated; feedback is applied once. */
  rateTurn(turnId: string, rating: FeedbackRating, note: string | undefined, at: Date): Promise<boolean>;
  recordModelOutcome(model: string, outcome: { win: boolean }, at: Date): Promise<void>;
  modelStats(): Promise<ModelStat[]>;
  feedbackStats(): Promise<{ good: number; bad: number; unrated: number }>;
}

export interface SessionStore {
  appendMessage(sessionId: string, message: Message): Promise<void>;
  recentMessages(sessionId: string, limit: number): Promise<Message[]>;
  newSessionId(): string;
  /** Recent sessions for the TUI browser, newest first. */
  listSessions(limit: number): Promise<SessionSummary[]>;
  /** Every persisted message for a session, oldest first. */
  listMessages(sessionId: string, limit?: number): Promise<Message[]>;
  renameSession(sessionId: string, title: string): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
  /** The session bound to an interface channel, such as a Telegram chat. */
  sessionForChannel(channel: string, key: string): Promise<string | undefined>;
  setSessionForChannel(channel: string, key: string, sessionId: string, at: Date): Promise<void>;
}

export interface ApprovalRequest {
  call: ToolCall;
  manifest: ToolManifest;
  reason: string;
  /** Lets a multi-chat gateway route the prompt back to the right conversation. */
  sessionId?: string;
}

export type ApprovalDecision = "approve" | "deny" | "always";

export interface ApprovalGateway {
  request(request: ApprovalRequest): Promise<ApprovalDecision>;
}

export interface ToolContext {
  workspace: string;
  sessionId: string;
  signal: AbortSignal;
  now: Date;
}

export interface Tool {
  readonly manifest: ToolManifest;
  parse(input: unknown): unknown;
  execute(input: unknown, context: ToolContext): Promise<ToolResult>;
}

export interface Toolbox {
  register(tool: Tool): void;
  list(): ToolManifest[];
  get(name: string): Tool | undefined;
  run(call: ToolCall, context: ToolContext): Promise<ToolResult>;
}

/** Files are the source of truth so the user can inspect every draft. */
export interface AuthoringStore {
  listSkills(status?: CapabilityStatus): Promise<Skill[]>;
  readSkill(name: string): Promise<Skill | undefined>;
  saveSkill(skill: Skill): Promise<void>;
  deleteSkill(name: string): Promise<void>;
  listTools(status?: CapabilityStatus): Promise<AuthoredTool[]>;
  readTool(name: string): Promise<AuthoredTool | undefined>;
  saveTool(tool: AuthoredTool): Promise<void>;
  deleteTool(name: string): Promise<void>;
  lastAuthoringRun(): Promise<Date | undefined>;
  markAuthoringRun(at: Date): Promise<void>;
}

/** The active, enabled skill index injected into the system prompt. */
export interface SkillCatalog {
  index(): Promise<SkillIndexEntry[]>;
}
