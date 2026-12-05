import { TelegramError, toMessage } from "../../domain/errors";
import type {
  TelegramApi,
  TelegramCallbackQuery,
  TelegramChat,
  TelegramMessage,
  TelegramSendOptions,
  TelegramUpdate,
  TelegramUser,
} from "../../domain/ports/telegram";

export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{
  ok: boolean;
  status: number;
  statusText: string;
  json(): Promise<unknown>;
}>;

interface RawResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}

interface RawUser {
  id: number;
  is_bot?: boolean;
  username?: string;
  first_name?: string;
}

interface RawChat {
  id: number;
  type: string;
  title?: string;
  username?: string;
}

interface RawMessage {
  message_id: number;
  chat: RawChat;
  from?: RawUser;
  date: number;
  text?: string;
}

interface RawCallbackQuery {
  id: string;
  from: RawUser;
  message?: RawMessage;
  data?: string;
}

interface RawUpdate {
  update_id: number;
  message?: RawMessage;
  callback_query?: RawCallbackQuery;
}

function toUser(raw: RawUser): TelegramUser {
  return {
    id: raw.id,
    ...(raw.is_bot !== undefined ? { isBot: raw.is_bot } : {}),
    ...(raw.username ? { username: raw.username } : {}),
    ...(raw.first_name ? { firstName: raw.first_name } : {}),
  };
}

function toChat(raw: RawChat): TelegramChat {
  return {
    id: raw.id,
    type: raw.type,
    ...(raw.title ? { title: raw.title } : {}),
    ...(raw.username ? { username: raw.username } : {}),
  };
}

function toTelegramMessage(raw: RawMessage): TelegramMessage {
  return {
    messageId: raw.message_id,
    chat: toChat(raw.chat),
    ...(raw.from ? { from: toUser(raw.from) } : {}),
    date: raw.date,
    ...(raw.text !== undefined ? { text: raw.text } : {}),
  };
}

function toUpdate(raw: RawUpdate): TelegramUpdate {
  return {
    updateId: raw.update_id,
    ...(raw.message ? { message: toTelegramMessage(raw.message) } : {}),
    ...(raw.callback_query
      ? {
          callbackQuery: {
            id: raw.callback_query.id,
            from: toUser(raw.callback_query.from),
            ...(raw.callback_query.message
              ? { message: toTelegramMessage(raw.callback_query.message) }
              : {}),
            ...(raw.callback_query.data !== undefined
              ? { data: raw.callback_query.data }
              : {}),
          } satisfies TelegramCallbackQuery,
        }
      : {}),
  };
}

function toReplyMarkup(options: TelegramSendOptions | undefined): Record<string, unknown> | undefined {
  if (!options?.inlineKeyboard) return undefined;
  return {
    inline_keyboard: options.inlineKeyboard.map((row) =>
      row.map((button) => ({
        text: button.text,
        ...(button.callbackData !== undefined
          ? { callback_data: button.callbackData }
          : {}),
      })),
    ),
  };
}

export class TelegramBotApi implements TelegramApi {
  constructor(
    private readonly token: string,
    private readonly baseUrl = "https://api.telegram.org",
    private readonly fetchImpl: FetchLike = fetch as FetchLike,
  ) {
    if (!token.trim()) {
      throw new TelegramError(
        "Telegram bot token is empty.",
        "Set [telegram].token in config.toml or OPENARC_TELEGRAM_TOKEN.",
      );
    }
  }

  private url(method: string): string {
    return `${this.baseUrl.replace(/\/+$/, "")}/bot${this.token}/${method}`;
  }

  private async call<T>(
    method: string,
    payload: Record<string, unknown>,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<T> {
    const signal = options.signal;
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason);
    if (signal?.aborted) controller.abort(signal.reason);
    else signal?.addEventListener("abort", onAbort, { once: true });

    const timer =
      options.timeoutMs && options.timeoutMs > 0
        ? setTimeout(
            () => controller.abort(new Error(`${method} timed out`)),
            options.timeoutMs,
          )
        : undefined;

    try {
      const response = await this.fetchImpl(this.url(method), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      let body: RawResponse<T>;
      try {
        body = (await response.json()) as RawResponse<T>;
      } catch {
        throw new TelegramError(
          `Telegram ${method} returned ${response.status} ${response.statusText} without JSON.`,
          "Check the network and the bot token.",
        );
      }

      if (!body.ok || body.result === undefined) {
        const hint =
          body.error_code === 401 || body.error_code === 404
            ? "Check the bot token from @BotFather."
            : body.error_code === 409
              ? "Another process is polling this bot, or a webhook is set. Stop the other bot or delete the webhook."
              : "Try again in a moment.";
        throw new TelegramError(
          `Telegram ${method} failed: ${body.description ?? `HTTP ${response.status}`}.`,
          hint,
        );
      }
      return body.result;
    } catch (error) {
      if (error instanceof TelegramError || signal?.aborted) throw error;
      throw new TelegramError(
        `Telegram ${method} failed: ${toMessage(error)}`,
        "Check the network and the bot token.",
      );
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async getMe(options: { signal?: AbortSignal } = {}): Promise<TelegramUser> {
    const raw = await this.call<RawUser>("getMe", {}, { signal: options.signal, timeoutMs: 20_000 });
    return toUser(raw);
  }

  async getUpdates(
    offset: number,
    options: { timeoutSeconds: number; signal?: AbortSignal },
  ): Promise<TelegramUpdate[]> {
    const raws = await this.call<RawUpdate[]>(
      "getUpdates",
      {
        offset,
        timeout: options.timeoutSeconds,
        allowed_updates: ["message", "callback_query"],
      },
      {
        signal: options.signal,
        timeoutMs: (options.timeoutSeconds + 20) * 1000,
      },
    );
    return raws.map(toUpdate);
  }

  async sendMessage(
    chatId: string,
    text: string,
    options: TelegramSendOptions = {},
  ): Promise<TelegramMessage> {
    const replyMarkup = toReplyMarkup(options);
    const raw = await this.call<RawMessage>("sendMessage", {
      chat_id: chatId,
      text,
      disable_web_page_preview: options.disablePreview ?? true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    return toTelegramMessage(raw);
  }

  async editMessageText(
    chatId: string,
    messageId: number,
    text: string,
    options: TelegramSendOptions = {},
  ): Promise<void> {
    const replyMarkup = toReplyMarkup(options);
    await this.call<unknown>("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      disable_web_page_preview: options.disablePreview ?? true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  }

  async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
    await this.call<unknown>("answerCallbackQuery", {
      callback_query_id: callbackQueryId,
      ...(text ? { text } : {}),
    });
  }

  async sendChatAction(chatId: string, action: "typing"): Promise<void> {
    await this.call<unknown>("sendChatAction", { chat_id: chatId, action });
  }
}
