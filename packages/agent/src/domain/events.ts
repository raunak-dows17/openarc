import type {
  Citation,
  ContextReport,
  ToolCall,
  ToolResult,
  Usage,
} from "./entities";

export interface RetrievalEvent {
  type: "retrieval";
  memoryHits: number;
  evidenceHits: number;
  didSearch: boolean;
  reason: string;
  stale: number;
  sources: Citation[];
}

export type AgentEvent =
  | { type: "turn.started"; turnId: string }
  | { type: "status"; message: string }
  | { type: "assistant.delta"; text: string }
  | { type: "tool.requested"; call: ToolCall }
  | { type: "tool.completed"; result: ToolResult }
  | { type: "approval.requested"; call: ToolCall; reason: string }
  | { type: "approval.resolved"; call: ToolCall; decision: string }
  | RetrievalEvent
  | { type: "context"; report: ContextReport }
  | { type: "assistant.message"; text: string; citations: Citation[] }
  | { type: "error"; message: string; hint?: string }
  | { type: "turn.completed"; steps: number; usage?: Usage; turnId?: string };
