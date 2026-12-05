import type { SearchResult } from "../../domain/entities";
import { ProviderError, toMessage } from "../../domain/errors";
import type { SearchProvider } from "../../domain/ports/platform";

/**
 * Tries providers in order and merges what comes back. A single blocked
 * provider never takes the whole turn down.
 */
export class FallbackSearch implements SearchProvider {
  readonly name = "fallback";

  constructor(private readonly providers: SearchProvider[]) {}

  async search(
    query: string,
    options: { limit?: number; signal?: AbortSignal } = {},
  ): Promise<SearchResult[]> {
    const limit = options.limit ?? 5;
    const collected: SearchResult[] = [];
    const seen = new Set<string>();
    const errors: string[] = [];

    for (const provider of this.providers) {
      if (collected.length >= limit) break;
      try {
        const results = await provider.search(query, {
          limit,
          ...(options.signal ? { signal: options.signal } : {}),
        });
        for (const result of results) {
          const key = result.url.replace(/#.*$/, "");
          if (seen.has(key)) continue;
          seen.add(key);
          collected.push(result);
          if (collected.length >= limit) break;
        }
      } catch (error) {
        errors.push(`${provider.name}: ${toMessage(error)}`);
      }
    }

    if (collected.length === 0) {
      throw new ProviderError(
        "Every search provider failed.",
        errors.join(" · "),
      );
    }

    return collected.slice(0, limit);
  }
}
