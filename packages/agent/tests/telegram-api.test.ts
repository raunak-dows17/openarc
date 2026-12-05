import { describe, expect, it } from "vitest";
import { TelegramBotApi, type FetchLike } from "../src/adapters/telegram/TelegramBotApi";
import { TelegramError } from "../src/domain/errors";

interface Call {
  url: string;
  body: Record<string, unknown>;
}

function response(body: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    async json() {
      return body;
    },
  };
}

function recorder(answer: unknown): { calls: Call[]; fetch: FetchLike } {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, body: JSON.parse(init?.body ?? "{}") as Record<string, unknown> });
    return response(answer);
  };
  return { calls, fetch: fetchImpl };
}

describe("telegram bot api", () => {
  it("sends messages with an inline keyboard and maps the response", async () => {
    const { calls, fetch } = recorder({
      ok: true,
      result: {
        message_id: 7,
        chat: { id: 42, type: "private" },
        date: 1_700_000_000,
        text: "hello",
      },
    });
    const api = new TelegramBotApi("123:abc", "https://example.test/", fetch);

    const message = await api.sendMessage("42", "hello", {
      inlineKeyboard: [
        [
          { text: "Approve", callbackData: "apr:1:approve" },
          { text: "Deny", callbackData: "apr:1:deny" },
        ],
      ],
    });

    expect(calls[0]?.url).toBe("https://example.test/bot123:abc/sendMessage");
    expect(calls[0]?.body).toMatchObject({
      chat_id: "42",
      text: "hello",
      reply_markup: {
        inline_keyboard: [
          [
            { text: "Approve", callback_data: "apr:1:approve" },
            { text: "Deny", callback_data: "apr:1:deny" },
          ],
        ],
      },
    });
    expect(message.messageId).toBe(7);
    expect(message.chat.id).toBe(42);
  });

  it("long-polls and maps snake_case updates", async () => {
    const { calls, fetch } = recorder({
      ok: true,
      result: [
        {
          update_id: 11,
          message: {
            message_id: 3,
            chat: { id: 42, type: "private" },
            from: { id: 42, is_bot: false, username: "raunak", first_name: "Raunak" },
            date: 1_700_000_000,
            text: "hello",
          },
          callback_query: {
            id: "cb-1",
            from: { id: 42, username: "raunak" },
            message: { message_id: 3, chat: { id: 42, type: "private" }, date: 1 },
            data: "apr:1:approve",
          },
        },
      ],
    });
    const api = new TelegramBotApi("123:abc", "https://example.test", fetch);

    const updates = await api.getUpdates(10, { timeoutSeconds: 5 });

    expect(calls[0]?.body).toMatchObject({
      offset: 10,
      timeout: 5,
      allowed_updates: ["message", "callback_query"],
    });
    expect(updates[0]?.updateId).toBe(11);
    expect(updates[0]?.message?.from?.username).toBe("raunak");
    expect(updates[0]?.callbackQuery?.data).toBe("apr:1:approve");
  });

  it("surfaces Bot API errors without leaking the token", async () => {
    const { fetch } = recorder({
      ok: false,
      error_code: 401,
      description: "Unauthorized",
    });
    const api = new TelegramBotApi("secret-token", "https://example.test", fetch);

    await expect(api.getMe()).rejects.toBeInstanceOf(TelegramError);
    await expect(api.getMe()).rejects.toThrow(/Unauthorized/);
    await expect(api.getMe()).rejects.not.toThrow(/secret-token/);
  });

  it("refuses to start without a token", () => {
    expect(() => new TelegramBotApi("  ")).toThrow(/token is empty/i);
  });
});
