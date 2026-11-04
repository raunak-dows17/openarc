import { randomUUID } from "node:crypto";
import type {
  AgentProfile,
  InstructionSet,
  Citation,
  KnowledgeEntry,
  Memory,
  Message,
  ModelMessage,
  PageContent,
  SearchResult,
  ToolCall,
  ToolResult,
  Usage,
} from "../../../domain/entities";
import type { AgentEvent } from "../../../domain/events";
import { toMessage } from "../../../domain/errors";
import type { ChatModel, Embedder } from "../../../domain/ports/chat";
import type { KnowledgeHit, KnowledgeLedger, MemoryStore } from "../../../domain/ports/memory";
import type {
  ApprovalGateway,
  Clock,
  InstructionStore,
  LearningStore,
  PageReader,
  SearchProvider,
  SessionStore,
  SkillCatalog,
  Toolbox,
  TraceStore,
} from "../../../domain/ports/platform";
import { ContextAssembler, type EvidenceBlock } from "../../../domain/services/ContextAssembler";
import { decideGrounding, groundingReasonText } from "../../../domain/services/GroundingGate";
import { ToolPolicy } from "../../../domain/services/ToolPolicy";
import {
  classifyQueryKind,
  freshnessLabel,
  isFresh,
  ttlSecondsFor,
} from "../../../domain/value-objects/Freshness";
import { TokenBudget } from "../../../domain/value-objects/Tokens";
import type { OpenArcConfig } from "../../config";

export interface AgentDeps {
  chatModel: ChatModel;
  embedder: Embedder | null;
  memory: MemoryStore;
  knowledge: KnowledgeLedger;
  search: SearchProvider;
  reader: PageReader;
  toolbox: Toolbox;
  policy: ToolPolicy;
  assembler: ContextAssembler;
  sessions: SessionStore;
  trace: TraceStore;
  learning: LearningStore;
  instructions: InstructionStore;
  skills: SkillCatalog;
  approvals: ApprovalGateway;
  clock: Clock;
  config: OpenArcConfig;
  profile: AgentProfile;
  modelName: string;
  numCtx: number;
}

export interface TurnInput {
  text: string;
  sessionId: string;
  forceSearch?: boolean;
  signal?: AbortSignal;
}

interface ResearchOutcome {
  evidence: EvidenceBlock[];
  citations: Citation[];
  didSearch: boolean;
  knowledgeIds: string[];
}

function toSearchQuery(text: string): string {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= 160) return cleaned;
  const sentence = cleaned.split(/(?<=[.?!])\s/)[0] ?? cleaned;
  return sentence.slice(0, 160);
}

function excerpt(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max)}…`;
}

function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const id = key(item);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(item);
  }
  return out;
}

export class HandleUserMessage {
  constructor(private readonly deps: AgentDeps) {}

  async *execute(input: TurnInput): AsyncGenerator<AgentEvent> {
    const now = this.deps.clock.now();
    const turnId = randomUUID();
    const signal = input.signal ?? new AbortController().signal;
    const trail: AgentEvent[] = [];
    const emit = (event: AgentEvent): AgentEvent => {
      trail.push(event);
      return event;
    };

    yield emit({ type: "turn.started", turnId });

    const userMessage: Message = {
      id: randomUUID(),
      role: "user",
      content: input.text,
      createdAt: now,
    };

    try {
      const history = await this.deps.sessions.recentMessages(input.sessionId, 40);
      await this.deps.sessions.appendMessage(input.sessionId, userMessage);
      const priorHistory = history.filter((message) => message.id !== userMessage.id);

      yield emit({ type: "status", message: "recalling memory" });
      const vector = await this.embedSafe(input.text);
      const [memories, knowledgeHits] = await Promise.all([
        this.recallMemories(input.text, vector),
        this.deps.knowledge.search(input.text, vector, 6),
      ]);

      const decision = decideGrounding({
        query: input.text,
        enabled: this.deps.config.grounding.enabled,
        force: input.forceSearch,
        hits: knowledgeHits.map((hit) => ({
          fresh: hit.fresh,
          score: hit.score,
          confidence: hit.entry.confidence,
        })),
      });
      yield emit({ type: "status", message: groundingReasonText(decision.reason) });

      let research: ResearchOutcome = {
        evidence:
          decision.reason === "conversational" ? [] : this.evidenceFromHits(knowledgeHits, now),
        citations: [],
        didSearch: false,
        knowledgeIds: [],
      };
      if (decision.action === "search") {
        research = yield* this.research(input.text, signal);
      }

      const citations = this.citationsFromEvidence(research.evidence);
      yield emit({
        type: "retrieval",
        memoryHits: memories.length,
        evidenceHits: research.evidence.length,
        didSearch: research.didSearch,
        reason: decision.reason,
        stale: research.evidence.filter((block) => block.stale).length,
        sources: citations,
      });

      const instructions = await this.loadInstructions(input.sessionId);
      const skills = await this.deps.skills.index().catch(() => []);
      const budget = new TokenBudget(this.deps.numCtx);
      const assembled = this.deps.assembler.assemble({
        profile: this.deps.profile,
        instructions,
        skills,
        memories,
        evidence: research.evidence,
        history: priorHistory,
        userText: input.text,
        now,
        budget,
      });
      const tools = this.deps.toolbox.list();
      yield emit({
        type: "context",
        report: { ...assembled.report, toolCount: tools.length },
      });

      const conversation: ModelMessage[] = [...assembled.messages];
      const toolSchemas = tools.map((manifest) => ({
        name: manifest.name,
        description: manifest.description,
        parameters: manifest.parameters,
      }));

      let steps = 0;
      let finalText = "";
      let usage: Usage | undefined;
      let stoppedAtLimit = false;

      while (steps < this.deps.config.model.maxSteps) {
        steps += 1;
        if (signal.aborted) break;

        const outcome = yield* this.streamCompletion(conversation, toolSchemas, signal);
        usage = outcome.usage ?? usage;

        if (outcome.calls.length === 0) {
          finalText = outcome.text.trim();
          break;
        }

        conversation.push({
          role: "assistant",
          content: outcome.text,
          toolCalls: outcome.calls,
        });

        for (const call of outcome.calls) {
          const result = yield* this.runTool(call, input.sessionId, signal);
          conversation.push({
            role: "tool",
            content: this.formatToolResult(result),
            toolName: call.name,
            toolCallId: call.id,
          });
        }

        if (steps >= this.deps.config.model.maxSteps) stoppedAtLimit = true;
      }

      if (!finalText) {
        finalText = stoppedAtLimit
          ? "I hit my step limit before I could finish that. Ask me to continue and I'll pick up from here."
          : "I couldn't produce an answer for that. Try rewording it, or check that Ollama is running.";
        yield emit({ type: "error", message: "no final answer", hint: stoppedAtLimit ? "step limit" : undefined });
      }

      const knowledgeIds: string[] = [];
      await this.deps.sessions.appendMessage(input.sessionId, {
        id: randomUUID(),
        role: "assistant",
        content: finalText,
        createdAt: this.deps.clock.now(),
      });
      const episodeId = await this.rememberEpisode(input.text, finalText, input.sessionId);
      const usedKnowledgeIds = uniqueBy(
        [
          ...research.evidence
            .map((block) => this.entryIdForUrl(block.url, knowledgeHits))
            .filter((id): id is string => Boolean(id)),
          ...research.knowledgeIds,
        ],
        (id) => id,
      );
      knowledgeIds.push(...usedKnowledgeIds);
      await this.deps.knowledge.markUsed(usedKnowledgeIds, this.deps.clock.now());
      await this.deps.learning
        .recordTurn({
          id: turnId,
          sessionId: input.sessionId,
          model: this.deps.modelName,
          userText: input.text,
          assistantText: finalText,
          memoryIds: uniqueBy(
            [...memories.map((memory) => memory.id), episodeId],
            (id) => id,
          ),
          knowledgeIds,
          createdAt: now,
        })
        .catch(() => undefined);

      yield emit({ type: "assistant.message", text: finalText, citations });
      yield emit({ type: "turn.completed", steps, usage, turnId });
    } catch (error) {
      yield emit({
        type: "error",
        message: toMessage(error),
        hint: "If this is a model error, run `openarc doctor`.",
      });
    } finally {
      for (const event of trail) {
        await this.deps.trace.append(input.sessionId, event).catch(() => undefined);
      }
    }
  }

  private async *streamCompletion(
    messages: ModelMessage[],
    tools: { name: string; description: string; parameters: Record<string, unknown> }[],
    signal: AbortSignal,
  ): AsyncGenerator<AgentEvent, { text: string; calls: ToolCall[]; usage?: Usage }> {
    let text = "";
    const calls: ToolCall[] = [];
    let usage: Usage | undefined;

    const stream = this.deps.chatModel.chat({
      model: this.deps.modelName,
      messages,
      tools,
      temperature: this.deps.config.model.temperature,
      numCtx: this.deps.numCtx,
      keepAlive: this.deps.config.model.keepAlive,
      signal,
    });

    for await (const chunk of stream) {
      if (chunk.type === "text") {
        text += chunk.text;
        yield { type: "assistant.delta", text: chunk.text };
      } else if (chunk.type === "tool_calls") {
        calls.push(...chunk.calls);
      } else if (chunk.type === "usage") {
        usage = chunk.usage;
      }
    }

    return { text, calls: uniqueBy(calls, (call) => call.id || `${call.name}:${JSON.stringify(call.args)}`), usage };
  }

  private async *runTool(
    call: ToolCall,
    sessionId: string,
    signal: AbortSignal,
  ): AsyncGenerator<AgentEvent, ToolResult> {
    const tool = this.deps.toolbox.get(call.name);
    if (!tool) {
      const result: ToolResult = {
        callId: call.id,
        name: call.name,
        ok: false,
        summary: `Unknown tool "${call.name}". Available tools: ${this.deps.toolbox
          .list()
          .map((manifest) => manifest.name)
          .join(", ")}`,
        error: "unknown tool",
        durationMs: 0,
      };
      yield { type: "tool.completed", result };
      return result;
    }

    const verdict = this.deps.policy.evaluate(call, tool.manifest);
    if (verdict.action === "deny") {
      const result: ToolResult = {
        callId: call.id,
        name: call.name,
        ok: false,
        summary: `Blocked by policy: ${verdict.reason}`,
        error: verdict.reason,
        durationMs: 0,
      };
      yield { type: "tool.completed", result };
      return result;
    }

    if (verdict.action === "ask") {
      yield { type: "approval.requested", call, reason: verdict.reason };
      const decision = await this.deps.approvals.request({
        call,
        manifest: tool.manifest,
        reason: verdict.reason,
        sessionId,
      });
      yield { type: "approval.resolved", call, decision };
      if (decision === "deny") {
        const result: ToolResult = {
          callId: call.id,
          name: call.name,
          ok: false,
          summary: "The user denied this tool call. Do not retry it; ask what they would prefer.",
          error: "denied by user",
          durationMs: 0,
        };
        yield { type: "tool.completed", result };
        return result;
      }
    }

    yield { type: "tool.requested", call };
    const result = await this.deps.toolbox.run(call, {
      workspace: this.deps.config.paths.workspace,
      sessionId,
      signal,
      now: this.deps.clock.now(),
    });
    yield { type: "tool.completed", result };
    return result;
  }

  private formatToolResult(result: ToolResult): string {
    const status = result.ok ? "ok" : "error";
    return `[tool: ${result.name} · ${status} · ${result.durationMs}ms]\n${result.summary}`;
  }

  private async *research(query: string, signal: AbortSignal): AsyncGenerator<AgentEvent, ResearchOutcome> {
    const searchQuery = toSearchQuery(query);
    yield { type: "status", message: `searching the web for “${searchQuery}”` };

    let results: SearchResult[] = [];
    try {
      results = await this.deps.search.search(searchQuery, {
        limit: this.deps.config.grounding.results,
        signal,
      });
    } catch (error) {
      yield {
        type: "status",
        message: `search failed (${toMessage(error)}), using what I have`,
      };
      return { evidence: [], citations: [], didSearch: false, knowledgeIds: [] };
    }

    if (results.length === 0) {
      yield { type: "status", message: "no search results, using what I have" };
      return { evidence: [], citations: [], didSearch: false, knowledgeIds: [] };
    }

    const pages = await this.readPages(results, signal);
    const now = this.deps.clock.now();
    const evidence: EvidenceBlock[] = [];
    const knowledgeIds: string[] = [];
    const kind = classifyQueryKind(query);
    const ttlSeconds = ttlSecondsFor(kind);

    const textsToEmbed = pages.map((page) => excerpt(page?.markdown ?? "", 2400));
    const embeddings = await this.embedManySafe(textsToEmbed);

    for (const [index, page] of pages.entries()) {
      const url = page?.url;
      if (!url) continue;
      const title = page?.title;
      const content = excerpt(page?.markdown ?? "", 2400);
      if (!content) continue;

      const previous = await this.deps.knowledge.byUrl(url);
      const entry: KnowledgeEntry = {
        id: randomUUID(),
        claim: `${title ?? url}\n${content}`,
        kind,
        sourceUrl: url,
        ...(title ? { sourceTitle: title } : {}),
        fetchedAt: now,
        verifiedAt: now,
        ttlSeconds,
        confidence: 0.75,
        useCount: 0,
        ...(embeddings[index] ? { embedding: embeddings[index] } : {}),
      };
      await this.deps.knowledge.upsert(entry);
      knowledgeIds.push(entry.id);
      if (previous && previous.id !== entry.id) {
        await this.deps.knowledge.supersede(previous.id, entry.id);
      }

      const memory: Memory = {
        id: randomUUID(),
        kind: "fact",
        content: `${title ?? url}: ${excerpt(content, 600)}`,
        importance: kind === "volatile" ? 0.5 : 0.65,
        confidence: 0.7,
        sourceUrl: url,
        createdAt: now,
        useCount: 0,
        ...(embeddings[index] ? { embedding: embeddings[index] } : {}),
      };
      await this.deps.memory.save(memory);

      evidence.push({
        index: evidence.length + 1,
        ...(title ? { title } : {}),
        url,
        content,
        freshness: "verified just now",
        stale: false,
      });
    }

    if (evidence.length === 0) {
      for (const result of results.slice(0, 3)) {
        evidence.push({
          index: evidence.length + 1,
          title: result.title,
          url: result.url,
          content: result.snippet,
          freshness: "search snippet · unverified page",
          stale: false,
        });
      }
    }

    yield {
      type: "status",
      message: `grounded in ${evidence.length} source${evidence.length === 1 ? "" : "s"}`,
    };

    return {
      evidence: evidence.slice(0, 4),
      citations: [],
      didSearch: true,
      knowledgeIds,
    };
  }

  private async readPages(
    results: SearchResult[],
    signal: AbortSignal,
  ): Promise<Array<PageContent | undefined>> {
    const targets = results.slice(0, Math.max(1, this.deps.config.grounding.maxPages));
    const settled = await Promise.allSettled(
      targets.map((result) => this.deps.reader.read(result.url, { signal })),
    );
    return settled.map((outcome) => (outcome.status === "fulfilled" ? outcome.value : undefined));
  }

  private evidenceFromHits(hits: KnowledgeHit[], now: Date): EvidenceBlock[] {
    return hits.slice(0, 4).map((hit, index) => ({
      index: index + 1,
      ...(hit.entry.sourceTitle ? { title: hit.entry.sourceTitle } : {}),
      ...(hit.entry.sourceUrl ? { url: hit.entry.sourceUrl } : {}),
      content: hit.entry.claim,
      freshness: freshnessLabel(hit.entry, now),
      stale: !isFresh(hit.entry, now),
    }));
  }

  private citationsFromEvidence(evidence: EvidenceBlock[]): Citation[] {
    const now = this.deps.clock.now();
    return evidence
      .filter((block): block is EvidenceBlock & { url: string } => Boolean(block.url))
      .map((block) => ({
        ...(block.title ? { title: block.title } : {}),
        url: block.url,
        fetchedAt: now,
        stale: block.stale,
      }));
  }

  private entryIdForUrl(url: string | undefined, hits: KnowledgeHit[]): string | undefined {
    if (!url) return undefined;
    return hits.find((hit) => hit.entry.sourceUrl === url)?.entry.id;
  }

  private async recallMemories(query: string, vector: Float32Array | null): Promise<Memory[]> {
    const [byText, byVector] = await Promise.all([
      this.deps.memory.searchByText(query, 6).catch(() => [] as Memory[]),
      vector ? this.deps.memory.searchByVector(vector, 6).catch(() => [] as Memory[]) : Promise.resolve([] as Memory[]),
    ]);
    return uniqueBy([...byVector, ...byText], (memory) => memory.id).slice(0, 6);
  }

  private async rememberEpisode(userText: string, assistantText: string, sessionId: string): Promise<string> {
    const content = `User: ${excerpt(userText, 900)}\nAssistant: ${excerpt(assistantText, 1200)}`;
    const vector = await this.embedSafe(content);
    const id = randomUUID();
    await this.deps.memory.save({
      id,
      kind: "episode",
      content,
      importance: 0.45,
      confidence: 0.6,
      createdAt: this.deps.clock.now(),
      useCount: 0,
      sessionId,
      ...(vector ? { embedding: vector } : {}),
    });
    return id;
  }

  private async embedSafe(text: string): Promise<Float32Array | null> {
    if (!this.deps.embedder) return null;
    try {
      const [vector] = await this.deps.embedder.embed([text]);
      return vector ?? null;
    } catch {
      return null;
    }
  }

  private async embedManySafe(texts: string[]): Promise<Array<Float32Array | undefined>> {
    if (!this.deps.embedder || texts.length === 0) return texts.map(() => undefined);
    try {
      return await this.deps.embedder.embed(texts);
    } catch {
      return texts.map(() => undefined);
    }
  }

  private async loadInstructions(sessionId: string): Promise<InstructionSet[]> {
    try {
      return await this.deps.instructions.listForSession(sessionId);
    } catch {
      // Instructions are guidance: a storage failure must not break the turn.
      return [];
    }
  }
}
