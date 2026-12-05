/** The small slice of the Telegram Bot API that openarc uses. */

export interface TelegramUser {
  id: number;
  isBot?: boolean;
  username?: string;
  firstName?: string;
}

export interface TelegramChat {
  id: number;
  type: string;
  title?: string;
  username?: string;
}

export interface TelegramMessage {
  messageId: number;
  chat: TelegramChat;
  from?: TelegramUser;
  date: number;
  text?: string;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  updateId: number;
  message?: TelegramMessage;
  callbackQuery?: TelegramCallbackQuery;
}

export interface TelegramInlineButton {
  text: string;
  callbackData?: string;
}

export interface TelegramSendOptions {
  inlineKeyboard?: TelegramInlineButton[][];
  disablePreview?: boolean;
}

export interface TelegramApi {
  getMe(options?: { signal?: AbortSignal }): Promise<TelegramUser>;
  getUpdates(
    offset: number,
    options: { timeoutSeconds: number; signal?: AbortSignal },
  ): Promise<TelegramUpdate[]>;
  sendMessage(chatId: string, text: string, options?: TelegramSendOptions): Promise<TelegramMessage>;
  editMessageText(
    chatId: string,
    messageId: number,
    text: string,
    options?: TelegramSendOptions,
  ): Promise<void>;
  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void>;
  sendChatAction(chatId: string, action: "typing"): Promise<void>;
}
