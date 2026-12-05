import type { OpenArc } from "../../composition/container";
import { ConfigError } from "../../domain/errors";
import { TelegramBotApi } from "../../adapters/telegram/TelegramBotApi";
import { TelegramBot } from "../telegram/TelegramBot";
import { style } from "./style";

export interface TelegramRunOptions {
  model?: string;
}

/** `openarc telegram` — long-poll the Bot API until Ctrl+C. */
export async function runTelegram(
  container: OpenArc,
  _options: TelegramRunOptions = {},
): Promise<number> {
  const settings = container.config.telegram;
  if (!settings.token) {
    throw new ConfigError(
      "Telegram is not configured.",
      "Create a bot with @BotFather, then set [telegram].token in ~/.openarc/config.toml or OPENARC_TELEGRAM_TOKEN.",
    );
  }

  const baseUrl = process.env["OPENARC_TELEGRAM_API_BASE"]?.trim();
  const api = new TelegramBotApi(settings.token, baseUrl || undefined);
  const bot = new TelegramBot({
    api,
    runtime: container,
    allowedUsers: settings.allowedUsers,
    approvalTimeoutMs: settings.approvalTimeoutMs,
    log: (line) => console.log(`${style.dim("[telegram]")} ${line}`),
  });

  if (settings.allowedUsers.length === 0) {
    console.log(
      style.yellow(
        "telegram is in pairing mode — message the bot to learn your user id, then add it to [telegram].allowed_users.",
      ),
    );
  }

  const controller = new AbortController();
  const stop = (signal: string) => {
    console.log(`${style.dim("[telegram]")} received ${signal}, stopping…`);
    controller.abort();
  };
  const onInt = () => stop("SIGINT");
  const onTerm = () => stop("SIGTERM");
  process.once("SIGINT", onInt);
  process.once("SIGTERM", onTerm);

  try {
    await bot.run(controller.signal);
    return 0;
  } finally {
    process.off("SIGINT", onInt);
    process.off("SIGTERM", onTerm);
  }
}
