import type {
  AgentProfile,
  AuthoredTool,
  Citation,
  ContextReport,
  FeedbackRating,
  Job,
  MemoryKind,
  ModelStat,
  Skill,
} from "../../domain/entities";
import type { AgentEvent } from "../../domain/events";
import { OpenArcError, toMessage } from "../../domain/errors";
import type { ApprovalGateway, SessionStore } from "../../domain/ports/platform";
import type {
  TelegramApi,
  TelegramCallbackQuery,
  TelegramMessage,
  TelegramUpdate,
  TelegramUser,
} from "../../domain/ports/telegram";
import type { OpenArcConfig } from "../../application/config";
import type { FeedbackOutcome } from "../../application/use-cases/learning/RecordFeedback";
import type { ProfileOverview } from "../../application/use-cases/profile/ManageProfile";
import type { AuthoringOutcome } from "../../application/use-cases/capabilities/AuthorCapability";
import { describeUser, isUserAllowed } from "./allowlist";
import { TelegramApprovalGateway } from "./TelegramApprovals";

const CHANNEL = "telegram";
const MAX_MESSAGE = 3900;

/** The dependencies the bot actually needs, so it can be tested without a full container. */
export interface TelegramRuntime {
  readonly config: OpenArcConfig;
  readonly modelName: string;
  readonly plan: { numCtx: number };
  readonly profile: AgentProfile;
  sessions: Pick<SessionStore, "newSessionId" | "sessionForChannel" | "setSessionForChannel">;
  memory: {
    stats(): Promise<{ count: number; byKind: Record<MemoryKind, number> }>;
  };
  knowledge: {
    stats(): Promise<{ count: number; fresh: number; stale: number }>;
  };
  learning: {
    feedbackStats(): Promise<{ good: number; bad: number; unrated: number }>;
    modelStats(): Promise<ModelStat[]>;
  };
  feedback: {
    execute(input: {
      sessionId: string;
      rating: FeedbackRating;
      note?: string;
    }): Promise<FeedbackOutcome>;
  };
  profiles: {
    overview(): Promise<ProfileOverview>;
  };
  jobs: {
    list(): Promise<Job[]>;
  };
  models: {
    listModels(): Promise<Array<{ name: string; sizeBytes: number }>>;
  };
  authoring: {
    listSkills(): Promise<Skill[]>;
    listTools(): Promise<AuthoredTool[]>;
    approveSkill(name: string): Promise<Skill>;
    rejectSkill(name: string): Promise<Skill>;
    setSkillEnabled(name: string, enabled: boolean): Promise<Skill>;
    removeSkill(name: string): Promise<Skill>;
    approveTool(name: string): Promise<AuthoredTool>;
    rejectTool(name: string): Promise<AuthoredTool>;
    setToolEnabled(name: string, enabled: boolean): Promise<AuthoredTool>;
    removeTool(name: string): Promise<AuthoredTool>;
  };
  author: {
    propose(signal?: AbortSignal): Promise<AuthoringOutcome>;
  };
  agent: {
    execute(input: {
      text: string;
      sessionId: string;
      signal?: AbortSignal;
    }): AsyncGenerator<AgentEvent>;
  };
  setModel(name: string): Promise<void>;
  setApprovals(gateway: ApprovalGateway): void;
  refreshAuthoredTools(): Promise<void>;
}

export interface TelegramBotOptions {
  api: TelegramApi;
  runtime: TelegramRuntime;
  allowedUsers: string[];
  approvalTimeoutMs: number;
  pollTimeoutSeconds?: number;
  log?: (line: string) => void;
  now?: () => Date;
}

export interface ParsedCommand {
  command: string;
  arg: string;
}

const DENY_ALL: ApprovalGateway = { request: async () => "deny" };

export function parseCommand(text: string): ParsedCommand | undefined {
  const match = /^\/([A-Za-z0-9_]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return undefined;
  const command = match[1];
  if (!command) return undefined;
  return { command: command.toLowerCase(), arg: (match[2] ?? "").trim() };
}

/** Splits long answers on a newline or word boundary so Telegram accepts them. */
export function chunkMessage(text: string, limit = MAX_MESSAGE): string[] {
  if (text.length <= limit) return text.trim() ? [text] : [];

  const chunks: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n", limit);
    if (cut < Math.floor(limit / 2)) cut = rest.lastIndexOf(" ", limit);
    if (cut < Math.floor(limit / 2)) cut = limit;
    const head = rest.slice(0, cut).trimEnd();
    if (head) chunks.push(head);
    rest = rest.slice(cut).replace(/^\s+/, "");
  }
  if (rest.trim()) chunks.push(rest.trim());
  return chunks;
}

function formatWhen(date: Date | undefined): string {
  if (!date) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function formatSources(citations: Citation[]): string {
  if (citations.length === 0) return "no sources in the last answer";
  return citations
    .map(
      (citation, index) =>
        `[${index + 1}] ${citation.title ?? citation.url}${citation.stale ? " (stale)" : ""}\n${citation.url}`,
    )
    .join("\n");
}

function withSources(text: string, citations: Citation[]): string {
  if (citations.length === 0) return text;
  return `${text}\n\nSources:\n${formatSources(citations)}`;
}

function describeError(error: unknown): string {
  if (error instanceof OpenArcError) {
    return error.hint ? `${error.message}\n${error.hint}` : error.message;
  }
  return toMessage(error);
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

export class TelegramBot {
  private readonly api: TelegramApi;
  private readonly runtime: TelegramRuntime;
  private readonly allowedUsers: string[];
  private readonly pollTimeoutSeconds: number;
  private readonly log: (line: string) => void;
  private readonly now: () => Date;
  private readonly approvals: TelegramApprovalGateway;
  private readonly queues = new Map<string, Promise<void>>();
  private readonly sessionChats = new Map<string, string>();
  private readonly lastSources = new Map<string, Citation[]>();
  private readonly lastContext = new Map<string, ContextReport>();
  private offset = 0;

  constructor(options: TelegramBotOptions) {
    this.api = options.api;
    this.runtime = options.runtime;
    this.allowedUsers = options.allowedUsers;
    this.pollTimeoutSeconds = options.pollTimeoutSeconds ?? 25;
    this.log = options.log ?? (() => {});
    this.now = options.now ?? (() => new Date());
    this.approvals = new TelegramApprovalGateway({
      api: options.api,
      timeoutMs: options.approvalTimeoutMs,
      log: this.log,
      chatForSession: (sessionId) => this.sessionChats.get(sessionId),
    });
  }

  /** Long-polls Telegram until the signal aborts. */
  async run(signal: AbortSignal): Promise<void> {
    const me = await this.api.getMe({ signal });
    this.log(
      `telegram connected as ${me.username ? `@${me.username}` : me.firstName ?? String(me.id)}`,
    );
    if (this.allowedUsers.length === 0) {
      this.log("telegram pairing mode: allowed_users is empty; only user IDs are echoed");
    } else {
      this.log(`telegram allowlist: ${this.allowedUsers.join(", ")}`);
    }

    this.runtime.setApprovals(this.approvals);
    try {
      while (!signal.aborted) {
        let updates: TelegramUpdate[];
        try {
          updates = await this.api.getUpdates(this.offset, {
            timeoutSeconds: this.pollTimeoutSeconds,
            signal,
          });
        } catch (error) {
          if (signal.aborted) break;
          this.log(`telegram poll failed: ${toMessage(error)}`);
          await abortableSleep(2_000, signal);
          continue;
        }

        for (const update of updates) {
          if (update.updateId >= this.offset) this.offset = update.updateId + 1;
          void this.handleUpdate(update, signal).catch((error: unknown) => {
            this.log(`telegram update failed: ${toMessage(error)}`);
          });
        }
        if (updates.length === 0) await abortableSleep(200, signal);
      }
    } finally {
      this.approvals.dispose();
      this.runtime.setApprovals(DENY_ALL);
      await Promise.allSettled([...this.queues.values()]);
    }
  }

  /** Handles one update. Exposed so tests and a future webhook can drive the bot. */
  async handleUpdate(update: TelegramUpdate, signal?: AbortSignal): Promise<void> {
    const callback = update.callbackQuery;
    if (callback) {
      await this.handleCallback(callback);
      return;
    }

    const message = update.message;
    if (!message) return;

    if (message.chat.type !== "private") {
      await this.reply(String(message.chat.id), "I only respond in direct messages.");
      return;
    }

    const from = message.from;
    if (!from) return;
    if (!isUserAllowed(from, this.allowedUsers)) {
      await this.handleUnauthorized(message, from);
      return;
    }

    if (!message.text?.trim()) {
      await this.reply(String(message.chat.id), "I can only read text messages for now.");
      return;
    }

    const key = String(message.chat.id);
    await this.enqueue(key, async () => {
      if (signal?.aborted) return;
      await this.handleMessage(message, signal);
    });
  }

  private async handleCallback(query: TelegramCallbackQuery): Promise<void> {
    if (!isUserAllowed(query.from, this.allowedUsers)) {
      await this.answer(query.id, "Not authorized.");
      return;
    }
    const chat = query.message?.chat;
    if (chat && chat.type !== "private") {
      await this.answer(query.id, "Direct messages only.");
      return;
    }
    const handled = await this.approvals.handleCallback(query);
    if (!handled) await this.answer(query.id, "Unknown action.");
  }

  private async handleUnauthorized(
    message: TelegramMessage,
    from: TelegramUser,
  ): Promise<void> {
    const chatId = String(message.chat.id);
    this.log(`telegram ignored unauthorized user ${describeUser(from)} in chat ${chatId}`);

    if (this.allowedUsers.length === 0) {
      await this.reply(
        chatId,
        [
          "Pairing mode — no users are allowed yet.",
          "",
          `Your Telegram user id: ${from.id}${from.username ? ` (@${from.username})` : ""}`,
          `Chat id: ${message.chat.id}`,
          "",
          "Add that id (or @username) to [telegram].allowed_users in ~/.openarc/config.toml,",
          "then restart `openarc telegram`.",
        ].join("\n"),
      );
      return;
    }

    await this.reply(chatId, "Not authorized.");
  }

  private async handleMessage(message: TelegramMessage, signal?: AbortSignal): Promise<void> {
    const chatId = String(message.chat.id);
    const text = message.text?.trim() ?? "";
    if (!text) return;

    const command = parseCommand(text);
    if (command) {
      await this.handleCommand(chatId, command, signal);
      return;
    }

    await this.runTurn(chatId, text, signal);
  }

  private async handleCommand(
    chatId: string,
    command: ParsedCommand,
    signal?: AbortSignal,
  ): Promise<void> {
    try {
      switch (command.command) {
        case "start":
        case "help":
          await this.reply(chatId, this.helpText());
          return;

        case "new":
        case "clear": {
          const sessionId = await this.sessionFor(chatId, true);
          this.lastSources.delete(chatId);
          this.lastContext.delete(chatId);
          await this.reply(chatId, `New session ${sessionId}. Context cleared.`);
          return;
        }

        case "whoami": {
          const sessionId = await this.sessionFor(chatId);
          await this.reply(
            chatId,
            [
              `chat: ${chatId}`,
              `session: ${sessionId}`,
              `model: ${this.runtime.modelName} · ${this.runtime.plan.numCtx} ctx`,
            ].join("\n"),
          );
          return;
        }

        case "status":
          await this.reply(
            chatId,
            [
              `session: ${(await this.sessionFor(chatId)).slice(0, 8)}`,
              `model: ${this.runtime.modelName} · ${this.runtime.plan.numCtx} ctx`,
              `grounding: ${this.runtime.config.grounding.enabled ? "on" : "off"}`,
              `approvals: ${this.runtime.config.tools.approval}`,
            ].join("\n"),
          );
          return;

        case "stats": {
          const [feedback, models, memory, knowledge] = await Promise.all([
            this.runtime.learning.feedbackStats(),
            this.runtime.learning.modelStats(),
            this.runtime.memory.stats(),
            this.runtime.knowledge.stats(),
          ]);
          const modelLines =
            models.length === 0
              ? "no rated turns yet"
              : models
                  .map((stat) => {
                    const rate =
                      stat.tasks > 0 ? Math.round((stat.wins / stat.tasks) * 100) : 0;
                    return `${stat.model}: ${stat.wins}/${stat.tasks} good (${rate}%)`;
                  })
                  .join("\n");
          await this.reply(
            chatId,
            [
              `feedback: ${feedback.good} good · ${feedback.bad} bad · ${feedback.unrated} unrated`,
              `memory: ${memory.count} · knowledge: ${knowledge.count} (${knowledge.fresh} fresh, ${knowledge.stale} stale)`,
              "models:",
              modelLines,
            ].join("\n"),
          );
          return;
        }

        case "memory": {
          const [memory, knowledge] = await Promise.all([
            this.runtime.memory.stats(),
            this.runtime.knowledge.stats(),
          ]);
          const kinds = Object.entries(memory.byKind)
            .filter(([, count]) => count > 0)
            .map(([kind, count]) => `${kind} ${count}`)
            .join(", ");
          await this.reply(
            chatId,
            `memories: ${memory.count} (${kinds || "empty"})\nknowledge: ${knowledge.count} · ${knowledge.fresh} fresh · ${knowledge.stale} stale`,
          );
          return;
        }

        case "sources": {
          const citations = this.lastSources.get(chatId) ?? [];
          await this.reply(chatId, formatSources(citations));
          return;
        }

        case "context": {
          const report = this.lastContext.get(chatId);
          await this.reply(
            chatId,
            report
              ? `${report.used}/${report.numCtx} tokens · ${JSON.stringify(report.sections)} · omitted ${report.omittedHistory} turns · ${report.memoryHits} memories · ${report.evidenceHits} evidence · ${report.toolCount} tools`
              : "no context report yet",
          );
          return;
        }

        case "good":
        case "bad": {
          const sessionId = await this.sessionFor(chatId);
          const outcome = await this.runtime.feedback.execute({
            sessionId,
            rating: command.command === "good" ? "good" : "bad",
            ...(command.arg ? { note: command.arg } : {}),
          });
          await this.reply(
            chatId,
            command.command === "good"
              ? `Thanks — reinforced ${outcome.memoryAdjusted} memor${outcome.memoryAdjusted === 1 ? "y" : "ies"} and ${outcome.knowledgeAdjusted} source${outcome.knowledgeAdjusted === 1 ? "" : "s"}.`
              : `Noted — decayed ${outcome.memoryAdjusted} memor${outcome.memoryAdjusted === 1 ? "y" : "ies"} and disputed ${outcome.knowledgeAdjusted} source${outcome.knowledgeAdjusted === 1 ? "" : "s"}. They will be re-verified next time.`,
          );
          return;
        }

        case "models": {
          const models = await this.runtime.models.listModels();
          await this.reply(
            chatId,
            models
              .map(
                (model) =>
                  `${model.name === this.runtime.modelName ? "●" : "○"} ${model.name}${
                    model.sizeBytes > 0 ? ` (${(model.sizeBytes / 1024 ** 3).toFixed(1)} GB)` : ""
                  }`,
              )
              .join("\n") || "no models",
          );
          return;
        }

        case "model": {
          if (!command.arg) {
            await this.reply(chatId, `current: ${this.runtime.modelName}`);
            return;
          }
          await this.runtime.setModel(command.arg);
          await this.reply(
            chatId,
            `now using ${this.runtime.modelName} at ${this.runtime.plan.numCtx} tokens`,
          );
          return;
        }

        case "profile": {
          const overview = await this.runtime.profiles.overview();
          await this.reply(
            chatId,
            [
              `agent: ${overview.profile.agentName}`,
              `user: ${overview.profile.userName || "(not set)"}`,
              `persona: ${overview.activePersona.name} — ${overview.activePersona.prompt.slice(0, 120)}`,
              `personas: ${overview.personas.map((persona) => persona.name).join(", ")}`,
            ].join("\n"),
          );
          return;
        }

        case "jobs": {
          const jobs = await this.runtime.jobs.list();
          await this.reply(
            chatId,
            jobs.length === 0
              ? "no jobs yet — add one with `openarc job add ...`"
              : jobs
                  .map(
                    (job) =>
                      `${job.enabled ? "on " : "off"} ${job.name} · ${job.cron} · next ${formatWhen(job.nextRunAt)} · ${job.enabled ? job.lastStatus ?? "waiting" : "off"} · ${job.runCount} run(s)`,
                  )
                  .join("\n"),
          );
          return;
        }

        case "skills": {
          const skills = await this.runtime.authoring.listSkills();
          await this.reply(
            chatId,
            skills.length === 0
              ? "no skills yet — send /author to draft one, or ask me to use skill_propose"
              : skills
                  .map(
                    (skill) =>
                      `${skill.status === "pending" ? "pending" : skill.enabled ? "on " : "off"} ${skill.name} · ${skill.description}${
                        skill.status === "pending" ? `\n  approve: /skill approve ${skill.name}` : ""
                      }`,
                  )
                  .join("\n"),
          );
          return;
        }

        case "skill": {
          const [verb, ...tail] = command.arg.split(/\s+/);
          const name = tail.join(" ").trim();
          if (!verb || !name) {
            await this.reply(chatId, "usage: /skill approve|reject|on|off|rm <name>");
            return;
          }
          if (verb === "approve") {
            const skill = await this.runtime.authoring.approveSkill(name);
            await this.reply(chatId, `approved skill “${skill.name}”`);
          } else if (verb === "reject") {
            const skill = await this.runtime.authoring.rejectSkill(name);
            await this.reply(chatId, `rejected skill “${skill.name}”`);
          } else if (verb === "on" || verb === "off") {
            const skill = await this.runtime.authoring.setSkillEnabled(name, verb === "on");
            await this.reply(chatId, `${verb === "on" ? "enabled" : "disabled"} skill “${skill.name}”`);
          } else if (verb === "rm" || verb === "remove") {
            const skill = await this.runtime.authoring.removeSkill(name);
            await this.reply(chatId, `removed skill “${skill.name}”`);
          } else {
            await this.reply(chatId, "usage: /skill approve|reject|on|off|rm <name>");
          }
          return;
        }

        case "tools": {
          const tools = await this.runtime.authoring.listTools();
          await this.reply(
            chatId,
            tools.length === 0
              ? "no authored tools yet — send /author to draft one, or ask me to use tool_propose"
              : tools
                  .map(
                    (tool) =>
                      `${tool.status === "pending" ? "pending" : tool.enabled ? "on " : "off"} ${tool.name} · ${tool.spec.kind} · ${tool.description}${
                        tool.status === "pending" ? `\n  approve: /tool approve ${tool.name}` : ""
                      }`,
                  )
                  .join("\n"),
          );
          return;
        }

        case "tool": {
          const [verb, ...tail] = command.arg.split(/\s+/);
          const name = tail.join(" ").trim();
          if (!verb || !name) {
            await this.reply(chatId, "usage: /tool approve|reject|on|off|rm <name>");
            return;
          }
          if (verb === "approve") {
            const tool = await this.runtime.authoring.approveTool(name);
            await this.runtime.refreshAuthoredTools();
            await this.reply(chatId, `approved tool “${tool.name}” — it is callable now`);
          } else if (verb === "reject") {
            const tool = await this.runtime.authoring.rejectTool(name);
            await this.reply(chatId, `rejected tool “${tool.name}”`);
          } else if (verb === "on" || verb === "off") {
            const tool = await this.runtime.authoring.setToolEnabled(name, verb === "on");
            await this.runtime.refreshAuthoredTools();
            await this.reply(chatId, `${verb === "on" ? "enabled" : "disabled"} tool “${tool.name}”`);
          } else if (verb === "rm" || verb === "remove") {
            const tool = await this.runtime.authoring.removeTool(name);
            await this.runtime.refreshAuthoredTools();
            await this.reply(chatId, `removed tool “${tool.name}”`);
          } else {
            await this.reply(chatId, "usage: /tool approve|reject|on|off|rm <name>");
          }
          return;
        }

        case "author": {
          const outcome = await this.runtime.author.propose(signal);
          await this.reply(
            chatId,
            outcome.kind === "skipped"
              ? `no draft: ${outcome.reason}`
              : `drafted ${outcome.kind} “${outcome.name}” — approve with /${outcome.kind} approve ${outcome.name}`,
          );
          return;
        }

        default:
          await this.reply(chatId, `unknown command /${command.command} — try /help`);
      }
    } catch (error) {
      await this.reply(chatId, `⚠️ ${describeError(error)}`);
    }
  }

  private async runTurn(
    chatId: string,
    text: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const sessionId = await this.sessionFor(chatId);
    this.sessionChats.set(sessionId, chatId);
    const stopTyping = this.startTyping(chatId);

    let answer = "";
    let errorText = "";
    let citations: Citation[] = [];
    let report: ContextReport | undefined;

    try {
      for await (const event of this.runtime.agent.execute({
        text,
        sessionId,
        ...(signal ? { signal } : {}),
      })) {
        switch (event.type) {
          case "retrieval":
            citations = event.sources;
            break;
          case "context":
            report = event.report;
            break;
          case "assistant.message":
            answer = event.text;
            citations = event.citations;
            break;
          case "error":
            errorText = event.hint ? `${event.message}\n${event.hint}` : event.message;
            break;
          default:
            break;
        }
      }
    } catch (error) {
      errorText = describeError(error);
    } finally {
      stopTyping();
      this.sessionChats.delete(sessionId);
    }

    this.lastSources.set(chatId, citations);
    if (report) this.lastContext.set(chatId, report);

    if (errorText) {
      await this.reply(chatId, `⚠️ ${errorText}`);
      return;
    }
    if (!answer.trim()) {
      await this.reply(chatId, "The model produced no answer. Try again.");
      return;
    }
    await this.reply(chatId, withSources(answer, citations));
  }

  private async sessionFor(chatId: string, fresh = false): Promise<string> {
    if (!fresh) {
      const existing = await this.runtime.sessions.sessionForChannel(CHANNEL, chatId);
      if (existing) return existing;
    }
    const sessionId = this.runtime.sessions.newSessionId();
    await this.runtime.sessions.setSessionForChannel(CHANNEL, chatId, sessionId, this.now());
    return sessionId;
  }

  private startTyping(chatId: string): () => void {
    const tick = () => {
      void this.api.sendChatAction(chatId, "typing").catch(() => {
        // A failed typing indicator must never break a turn.
      });
    };
    tick();
    const timer = setInterval(tick, 4_500);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  private enqueue(key: string, task: () => Promise<void>): Promise<void> {
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(task)
      .catch((error: unknown) => {
        this.log(`telegram chat ${key} failed: ${toMessage(error)}`);
      })
      .finally(() => {
        if (this.queues.get(key) === next) this.queues.delete(key);
      });
    this.queues.set(key, next);
    return next;
  }

  private async reply(chatId: string, text: string): Promise<void> {
    for (const chunk of chunkMessage(text)) {
      try {
        await this.api.sendMessage(chatId, chunk);
      } catch (error) {
        this.log(`telegram send failed: ${toMessage(error)}`);
        return;
      }
    }
  }

  private async answer(callbackId: string, text: string): Promise<void> {
    try {
      await this.api.answerCallbackQuery(callbackId, text);
    } catch (error) {
      this.log(`telegram callback answer failed: ${toMessage(error)}`);
    }
  }

  private helpText(): string {
    return [
      "openarc on Telegram",
      "",
      "Send a message to talk. Commands:",
      "/new — start a fresh session",
      "/status — model, context, and session",
      "/stats — feedback, memory, and model scores",
      "/memory — memory and knowledge counts",
      "/sources — citations from the last answer",
      "/context — last context budget",
      "/good [note] — rate the last answer",
      "/bad [note] — rate it as wrong",
      "/model [name] — show or switch the model",
      "/models — installed models",
      "/profile — identity and persona",
      "/jobs — scheduled jobs",
      "/skills — approved and pending skills",
      "/skill approve|reject|on|off|rm <name>",
      "/tools — approved and pending authored tools",
      "/tool approve|reject|on|off|rm <name>",
      "/author — draft one skill or tool now",
      "/whoami — chat, user, and session IDs",
      "/help — this text",
    ].join("\n");
  }
}
