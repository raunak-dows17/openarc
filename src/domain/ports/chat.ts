import type {
  ModelMessage,
  ModelSpec,
  ToolCall,
  ToolSchema,
  Usage,
} from "../entities";

export interface ChatRequest {
  model: string;
  messages: ModelMessage[];
  tools: ToolSchema[];
  temperature: number;
  numCtx: number;
  keepAlive?: string;
  /** Ask providers that support it to constrain output to a JSON object. */
  format?: "json";
  signal?: AbortSignal;
}

export type ChatChunk =
  | { type: "text"; text: string }
  | { type: "tool_calls"; calls: ToolCall[] }
  | { type: "usage"; usage: Usage };

export interface ChatModel {
  readonly id: string;
  describe(model: string): Promise<ModelSpec>;
  chat(request: ChatRequest): AsyncIterable<ChatChunk>;
}

export interface Embedder {
  readonly model: string;
  readonly dimensions: number;
  available(): Promise<boolean>;
  embed(texts: string[]): Promise<Float32Array[]>;
}
