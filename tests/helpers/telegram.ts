import { defaultConfig, type OpenArcConfig } from "../../src/application/config";
import type {
  AgentProfile,
  AuthoredTool,
  Citation,
  ContextReport,
  FeedbackRating,
  Job,
  MemoryKind,
  ModelStat,
  Persona,
  Skill,
  TurnRecord,
} from "../../src/domain/entities";
import type { AgentEvent } from "../../src/domain/events";
import type { ApprovalGateway } from "../../src/domain/ports/platform";
import type {
  TelegramApi,
  TelegramCallbackQuery,
  TelegramChat,
  TelegramMessage,
  TelegramSendOptions,
  TelegramUpdate,
  TelegramUser,
} from "../../src/domain/ports/telegram";
import type { FeedbackOutcome } from "../../src/application/use-cases/learning/RecordFeedback";
import type { ProfileOverview } from "../../src/application/use-cases/profile/ManageProfile";
import type { AuthoringOutcome } from "../../src/application/use-cases/capabilities/AuthorCapability";
import type { TelegramRuntime } from "../../src/interface/telegram/TelegramBot";
import { FakeSessionStore } from "./fakes";

export interface SentMessage {
  chatId: string;
  text: string;
  options?: TelegramSendOptions;
}

export interface SentEdit {
  chatId: string;
  messageId: number;
  text: string;
  options?: TelegramSendOptions;
}

export class FakeTelegramApi implements TelegramApi {
  readonly sent: SentMessage[] = [];
  readonly edits: SentEdit[] = [];
  readonly answers: Array<{ callbackId: string; text?: string }> = [];
  readonly actions: Array<{ chatId: string; action: string }> = [];
  updates: TelegramUpdate[] = [];
  me: TelegramUser = {
    id: 999,
    isBot: true,
    username: "openarc_test",
    firstName: "openarc",
  };
  failSend: Error | undefined;
  failEdit: Error | undefined;
  sendGate: Promise<void> | undefined;
  private served = false;
  private blockAfterFirstPoll = false;

  blockAfterServe(): void {
    this.blockAfterFirstPoll = true;
  }

  async getMe(): Promise<TelegramUser> {
    return this.me;
  }

  async getUpdates(
    offset: number,
    options: { timeoutSeconds: number; signal?: AbortSignal },
  ): Promise<TelegramUpdate[]> {
    if (this.blockAfterFirstPoll && this.served) {
      await new Promise<void>((resolve) => {
        if (options.signal?.aborted) {
          resolve();
          return;
        }
        options.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      return [];
    }
    this.served = true;
    const out = this.updates.filter((update) => update.updateId >= offset);
    this.updates = [];
    return out;
  }

  async sendMessage(
    chatId: string,
    text: string,
    options?: TelegramSendOptions,
  ): Promise<TelegramMessage> {
    if (this.sendGate) await this.sendGate;
    if (this.failSend) throw this.failSend;
    const message: TelegramMessage = {
      messageId: this.sent.length + 1,
      chat: { id: Number(chatId), type: "private" },
      date: Math.floor(Date.now() / 1000),
      text,
    };
    this.sent.push({ chatId, text, ...(options ? { options } : {}) });
    return message;
  }

  async editMessageText(
    chatId: string,
    messageId: number,
    text: string,
    options?: TelegramSendOptions,
  ): Promise<void> {
    if (this.failEdit) throw this.failEdit;
    this.edits.push({ chatId, messageId, text, ...(options ? { options } : {}) });
  }

  async answerCallbackQuery(callbackId: string, text?: string): Promise<void> {
    this.answers.push({ callbackId, ...(text ? { text } : {}) });
  }

  async sendChatAction(chatId: string, action: "typing"): Promise<void> {
    this.actions.push({ chatId, action });
  }

  texts(chatId?: string): string[] {
    return this.sent
      .filter((message) => chatId === undefined || message.chatId === chatId)
      .map((message) => message.text);
  }
}

export function privateMessage(
  text: string,
  options: {
    id?: number;
    userId?: number;
    username?: string;
    chatId?: number;
    updateId?: number;
  } = {},
): TelegramUpdate {
  const user: TelegramUser = {
    id: options.userId ?? 42,
    username: options.username ?? "raunak",
    firstName: "Raunak",
  };
  const chat: TelegramChat = {
    id: options.chatId ?? user.id ?? 42,
    type: "private",
  };
  return {
    updateId: options.updateId ?? 1,
    message: {
      messageId: options.id ?? 1,
      chat,
      from: user,
      date: 1_700_000_000,
      text,
    },
  };
}

export function callbackQuery(
  data: string,
  options: { id?: string; chatId?: number; userId?: number; messageId?: number } = {},
): TelegramCallbackQuery {
  return {
    id: options.id ?? "cb-1",
    from: { id: options.userId ?? 42, username: "raunak", firstName: "Raunak" },
    message: {
      messageId: options.messageId ?? 1,
      chat: { id: options.chatId ?? 42, type: "private" },
      date: 1_700_000_000,
    },
    data,
  };
}

export interface FakeAnswer {
  text: string;
  citations?: Citation[];
  context?: ContextReport;
  error?: string;
}

export class FakeTelegramRuntime implements TelegramRuntime {
  readonly config: OpenArcConfig = defaultConfig("/tmp/openarc-telegram-test");
  modelName = "fake-model";
  plan = { numCtx: 8192 };
  profile: AgentProfile = {
    agentName: "Nova",
    userName: "Raunak",
    persona: "a test persona",
  };
  sessions = new FakeSessionStore(true);
  memory = {
    stats: async (): Promise<{ count: number; byKind: Record<MemoryKind, number> }> => ({
      count: 3,
      byKind: {
        episode: 1,
        fact: 1,
        preference: 0,
        procedure: 0,
        insight: 1,
        error: 0,
      },
    }),
  };
  knowledge = {
    stats: async (): Promise<{ count: number; fresh: number; stale: number }> => ({
      count: 2,
      fresh: 1,
      stale: 1,
    }),
  };
  learning = {
    feedbackStats: async (): Promise<{ good: number; bad: number; unrated: number }> => ({
      good: 1,
      bad: 0,
      unrated: 2,
    }),
    modelStats: async (): Promise<ModelStat[]> => [
      { model: "fake-model", tasks: 1, wins: 1, toolPassRate: 0, updatedAt: new Date() },
    ],
  };
  feedback = {
    execute: async (input: {
      sessionId: string;
      rating: FeedbackRating;
      note?: string;
    }): Promise<FeedbackOutcome> => {
      this.feedbackCalls.push(input);
      const turn: TurnRecord = {
        id: "turn-1",
        sessionId: input.sessionId,
        model: this.modelName,
        userText: "question",
        assistantText: "answer",
        memoryIds: ["m1"],
        knowledgeIds: ["k1"],
        createdAt: new Date(),
      };
      return { turn, memoryAdjusted: 1, knowledgeAdjusted: 1 };
    },
  };
  profiles = {
    overview: async (): Promise<ProfileOverview> => {
      const now = new Date();
      const active: Persona = {
        id: "persona-1",
        name: "Default",
        prompt: "a test persona",
        createdAt: now,
        updatedAt: now,
      };
      return { profile: this.profile, activePersona: active, personas: [active] };
    },
  };
  jobs = {
    list: async (): Promise<Job[]> => this.jobList,
  };
  models = {
    listModels: async (): Promise<Array<{ name: string; sizeBytes: number }>> => [
      { name: "fake-model", sizeBytes: 5 * 1024 ** 3 },
      { name: "small-model", sizeBytes: 1 * 1024 ** 3 },
    ],
  };
  readonly skills: Skill[] = [];
  readonly authoredTools: AuthoredTool[] = [];
  readonly refreshedTools: number[] = [];
  authorOutcome: AuthoringOutcome = { kind: "skipped", reason: "nothing to learn yet" };
  authoring = {
    listSkills: async (): Promise<Skill[]> => [...this.skills],
    listTools: async (): Promise<AuthoredTool[]> => [...this.authoredTools],
    approveSkill: async (name: string): Promise<Skill> => this.changeSkill(name, (skill) => {
      skill.status = "active";
      skill.enabled = true;
    }),
    rejectSkill: async (name: string): Promise<Skill> => this.dropSkill(name),
    setSkillEnabled: async (name: string, enabled: boolean): Promise<Skill> =>
      this.changeSkill(name, (skill) => {
        skill.enabled = enabled;
      }),
    removeSkill: async (name: string): Promise<Skill> => this.dropSkill(name),
    approveTool: async (name: string): Promise<AuthoredTool> => this.changeTool(name, (tool) => {
      tool.status = "active";
      tool.enabled = true;
    }),
    rejectTool: async (name: string): Promise<AuthoredTool> => this.dropTool(name),
    setToolEnabled: async (name: string, enabled: boolean): Promise<AuthoredTool> =>
      this.changeTool(name, (tool) => {
        tool.enabled = enabled;
      }),
    removeTool: async (name: string): Promise<AuthoredTool> => this.dropTool(name),
  };
  author = {
    propose: async (): Promise<AuthoringOutcome> => this.authorOutcome,
  };
  agent = {
    execute: (input: {
      text: string;
      sessionId: string;
      signal?: AbortSignal;
    }): AsyncGenerator<AgentEvent> => this.executeTurn(input),
  };

  readonly executed: Array<{ text: string; sessionId: string }> = [];
  readonly feedbackCalls: Array<{
    sessionId: string;
    rating: FeedbackRating;
    note?: string;
  }> = [];
  readonly modelSwitches: string[] = [];
  readonly approvalGateways: ApprovalGateway[] = [];
  answers: FakeAnswer[] = [];
  jobList: Job[] = [];
  modelError: Error | undefined;

  async setModel(name: string): Promise<void> {
    if (this.modelError) throw this.modelError;
    this.modelSwitches.push(name);
    this.modelName = name;
  }

  setApprovals(gateway: ApprovalGateway): void {
    this.approvalGateways.push(gateway);
  }

  async refreshAuthoredTools(): Promise<void> {
    this.refreshedTools.push(this.authoredTools.length);
  }

  private changeSkill(name: string, edit: (skill: Skill) => void): Skill {
    const skill = this.skills.find((entry) => entry.name === name);
    if (!skill) throw new Error(`no skill ${name}`);
    edit(skill);
    return skill;
  }

  private dropSkill(name: string): Skill {
    const index = this.skills.findIndex((entry) => entry.name === name);
    if (index < 0) throw new Error(`no skill ${name}`);
    return this.skills.splice(index, 1)[0] as Skill;
  }

  private changeTool(name: string, edit: (tool: AuthoredTool) => void): AuthoredTool {
    const tool = this.authoredTools.find((entry) => entry.name === name);
    if (!tool) throw new Error(`no tool ${name}`);
    edit(tool);
    return tool;
  }

  private dropTool(name: string): AuthoredTool {
    const index = this.authoredTools.findIndex((entry) => entry.name === name);
    if (index < 0) throw new Error(`no tool ${name}`);
    return this.authoredTools.splice(index, 1)[0] as AuthoredTool;
  }

  private async *executeTurn(input: {
    text: string;
    sessionId: string;
    signal?: AbortSignal;
  }): AsyncGenerator<AgentEvent> {
    this.executed.push({ text: input.text, sessionId: input.sessionId });
    const answer = this.answers.shift() ?? { text: `echo: ${input.text}` };

    yield { type: "turn.started", turnId: "turn-1" };
    if (answer.context) yield { type: "context", report: answer.context };
    if (answer.citations) {
      yield {
        type: "retrieval",
        memoryHits: 0,
        evidenceHits: answer.citations.length,
        didSearch: true,
        reason: "test",
        stale: 0,
        sources: answer.citations,
      };
    }
    yield {
      type: "assistant.message",
      text: answer.text,
      citations: answer.citations ?? [],
    };
    if (answer.error) yield { type: "error", message: answer.error };
    yield { type: "turn.completed", steps: 1 };
  }
}
