import type { TelegramUser } from "../../domain/ports/telegram";

/**
 * Matches numeric IDs exactly, and usernames case-insensitively with or
 * without a leading `@`. There are deliberately no wildcards.
 */
export function isUserAllowed(user: TelegramUser, allow: string[]): boolean {
  const id = String(user.id);
  const username = user.username?.toLowerCase();

  for (const raw of allow) {
    const entry = raw.trim();
    if (!entry) continue;
    if (entry === id) return true;
    const handle = entry.startsWith("@") ? entry.slice(1) : entry;
    if (username && handle.toLowerCase() === username) return true;
  }
  return false;
}

export function describeUser(user: TelegramUser): string {
  return user.username ? `${user.id} (@${user.username})` : String(user.id);
}
