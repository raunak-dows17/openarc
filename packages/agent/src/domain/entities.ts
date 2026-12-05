export type Role = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ToolResult {
  callId: string;
  name: string;
  ok: boolean;
  /** The only thing the model is guaranteed to see. Keep it small. */
  summary: string;
  error?: string;
  durationMs: number;
  truncated?: boolean;
  artifactPath?: string;
}

export interface ModelMessage {
  role: Role;
  content: string;
  toolCalls?: ToolCall[];
  /** The tool that produced a `tool` message (Ollama-style). */
  toolName?: string;
  /** The `ToolCall` this `tool` message answers (OpenAI/Anthropic-style). */
  toolCallId?: string;
}

/** A persisted conversation message. */
export interface Message extends ModelMessage {
  id: string;
  createdAt: Date;
  tokens?: number;
}

/** A lightweight row for the session browser. */
export interface SessionSummary {
  id: string;
  title?: string;
  messageCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface Usage {
  promptTokens?: number;
  completionTokens?: number;
}

export interface ModelSpec {
  name: string;
  family?: string;
  parameterSize?: string;
  quantization?: string;
  sizeBytes: number;
  contextLength: number;
  layers?: number;
  kvHeads?: number;
  headDim?: number;
  embeddingLength?: number;
}

export interface Citation {
  title?: string;
  url: string;
  fetchedAt: Date;
  stale: boolean;
}

export type MemoryKind = "episode" | "fact" | "preference" | "procedure" | "insight" | "error";

export interface Memory {
  id: string;
  kind: MemoryKind;
  content: string;
  importance: number;
  confidence: number;
  sourceUrl?: string;
  createdAt: Date;
  lastUsedAt?: Date;
  useCount: number;
  sessionId?: string;
  embedding?: Float32Array;
}

export type KnowledgeKind = "volatile" | "web_fact" | "reference" | "personal" | "procedure";

export interface KnowledgeEntry {
  id: string;
  claim: string;
  kind: KnowledgeKind;
  sourceUrl?: string;
  sourceTitle?: string;
  fetchedAt: Date;
  verifiedAt: Date;
  ttlSeconds: number;
  confidence: number;
  supersededBy?: string;
  useCount: number;
  embedding?: Float32Array;
}

export interface AgentProfile {
  agentName: string;
  userName: string;
  persona: string;
}

export interface Persona {
  id: string;
  name: string;
  prompt: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProfileState {
  profile: AgentProfile;
  activePersonaId: string;
}

export type FeedbackRating = "good" | "bad";

/** A completed turn plus the memories and evidence it leaned on. */
export interface TurnRecord {
  id: string;
  sessionId: string;
  model: string;
  userText: string;
  assistantText: string;
  memoryIds: string[];
  knowledgeIds: string[];
  rating?: FeedbackRating;
  note?: string;
  createdAt: Date;
  ratedAt?: Date;
}

export interface ModelStat {
  model: string;
  tasks: number;
  wins: number;
  toolPassRate: number;
  updatedAt: Date;
}

export type JobStatus = "running" | "ok" | "error";

/** A scheduled prompt. Each run gets its own session but shares global memory. */
export interface Job {
  id: string;
  name: string;
  cron: string;
  prompt: string;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
  lastRunAt?: Date;
  nextRunAt?: Date;
  lastStatus?: JobStatus;
  lastError?: string;
  runCount: number;
}

export interface JobRun {
  id: string;
  jobId: string;
  sessionId: string;
  startedAt: Date;
  finishedAt?: Date;
  status: JobStatus;
  output?: string;
  error?: string;
}

export type InstructionScope = "global" | "agent" | "session";

export interface InstructionSet {
  id: string;
  scope: InstructionScope;
  name: string;
  content: string;
  priority: number;
  enabled: boolean;
  /** Set for session-scoped instructions; ignored for global and agent scopes. */
  sessionId?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  provider: string;
}

export interface PageContent {
  url: string;
  title: string;
  markdown: string;
  fetchedAt: Date;
  truncated: boolean;
}

export interface SkillIndexEntry {
  name: string;
  description: string;
  path: string;
  enabled: boolean;
}

/** Drafts stay in `pending/` until the user explicitly approves them. */
export type CapabilityStatus = "pending" | "active";
export type CapabilitySource = "agent" | "user";

/** A reusable procedure the agent can load on demand with `skill_read`. */
export interface Skill {
  id: string;
  name: string;
  description: string;
  content: string;
  enabled: boolean;
  status: CapabilityStatus;
  source: CapabilitySource;
  createdAt: Date;
  updatedAt: Date;
  approvedAt?: Date;
}

/**
 * Authored tools are declarative on purpose. They can read the workspace, make
 * a public GET request, or render text, but they never execute generated code.
 */
export type AuthoredToolKind = "http_get" | "workspace_read" | "template";

export interface AuthoredToolSpec {
  kind: AuthoredToolKind;
  /** `http_get`: https URL with optional {{param}} placeholders. */
  url?: string;
  /** `workspace_read`: path relative to the workspace. */
  path?: string;
  /** `template`: text with optional {{param}} placeholders. */
  template?: string;
  /** Maximum characters returned to the model. */
  maxChars?: number;
}

export interface AuthoredTool {
  id: string;
  name: string;
  title: string;
  description: string;
  parameters: Record<string, unknown>;
  spec: AuthoredToolSpec;
  permissions: Permission[];
  enabled: boolean;
  status: CapabilityStatus;
  source: CapabilitySource;
  createdAt: Date;
  updatedAt: Date;
  approvedAt?: Date;
}

export type Permission = "read" | "write" | "network" | "shell" | "memory" | "dangerous";

export interface ToolManifest {
  name: string;
  title: string;
  description: string;
  parameters: Record<string, unknown>;
  permissions: Permission[];
  timeoutMs: number;
  maxOutputChars: number;
  examples?: string[];
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ContextReport {
  numCtx: number;
  used: number;
  sections: Record<string, number>;
  omittedHistory: number;
  memoryHits: number;
  evidenceHits: number;
  toolCount: number;
}

/** A creator/brand profile for the Studio. No niche or language is hard-coded. */
export interface CreatorProfile {
  id: string;
  name: string;
  niche: string;
  audience: string;
  platforms: string[];
  formats: string[];
  durationPolicy: string;
  language: string;
  scriptStyle: string;
  tone: string;
  visualStyle: string;
  competitors: string[];
  editor: string;
  notes: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface HardwareProfile {
  totalRamBytes: number;
  freeRamBytes?: number;
  cpuModel: string;
  platform: string;
  arch: string;
  cores: number;
  gpuModel?: string;
  gpuVramBytes?: number;
  unifiedMemory?: boolean;
  diskFreeBytes?: number;
  diskTotalBytes?: number;
}
