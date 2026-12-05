import type { SearchResult } from "../../domain/entities";
import { ProviderError } from "../../domain/errors";
import type { SearchProvider } from "../../domain/ports/platform";
import { BROWSER_UA, cleanUrl, decodeEntities, stripTags } from "./html";

function parseResults(html: string, limit: number): SearchResult[] {
  const anchors = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
  const results: SearchResult[] = [];

  for (const anchor of anchors) {
    if (results.length >= limit) break;
    const attrs = anchor[1] ?? "";
    if (!/result__a/.test(attrs)) continue;

    const href = /href="([^"]+)"/.exec(attrs)?.[1];
    if (!href) continue;

    const start = (anchor.index ?? 0) + anchor[0].length;
    const tail = html.slice(start, start + 6000);
    const snippetHtml =
      /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(tail)?.[1] ?? "";
    const title = stripTags(anchor[2] ?? "");
    if (!title) continue;

    results.push({
      title,
      url: cleanUrl(href),
      snippet: stripTags(snippetHtml),
      provider: "duckduckgo",
    });
  }

  return results;
}

/** Free, keyless HTML search. The primary evidence source for openarc. */
export class DuckDuckGoSearch implements SearchProvider {
  readonly name = "duckduckgo";

  async search(
    query: string,
    options: { limit?: number; signal?: AbortSignal } = {},
  ): Promise<SearchResult[]> {
    const limit = options.limit ?? 5;
    const url = new URL("https://html.duckduckgo.com/html/");
    url.searchParams.set("q", query);
    url.searchParams.set("kl", "wt-wt");

    const signal = options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(12_000)])
      : AbortSignal.timeout(12_000);

    let response: Response;
    try {
      response = await fetch(url, {
        headers: {
          "user-agent": BROWSER_UA,
          accept: "text/html,application/xhtml+xml",
          "accept-language": "en-US,en;q=0.9",
        },
        signal,
      });
    } catch (error) {
      throw new ProviderError("DuckDuckGo is unreachable.", undefined, { cause: error });
    }

    if (!response.ok) {
      throw new ProviderError(`DuckDuckGo returned ${response.status}.`);
    }

    const html = decodeEntities(await response.text());
    if (/anomaly-modal|unusual traffic/i.test(html)) {
      throw new ProviderError("DuckDuckGo is rate limiting this machine.");
    }
    if (html.length < 500) {
      throw new ProviderError("DuckDuckGo returned an empty page.");
    }

    const results = parseResults(html, limit);
    if (results.length === 0) {
      throw new ProviderError("DuckDuckGo returned no parseable results.");
    }
    return results;
  }
}
