import type { SearchResult } from "../../domain/entities";
import type { SearchProvider } from "../../domain/ports/platform";
import { BROWSER_UA, stripTags } from "./html";

export class WikipediaSearch implements SearchProvider {
  readonly name = "wikipedia";

  async search(
    query: string,
    options: { limit?: number; signal?: AbortSignal } = {},
  ): Promise<SearchResult[]> {
    const limit = options.limit ?? 5;
    const url = new URL("https://en.wikipedia.org/w/api.php");
    url.searchParams.set("action", "query");
    url.searchParams.set("list", "search");
    url.searchParams.set("srsearch", query);
    url.searchParams.set("srlimit", String(limit));
    url.searchParams.set("format", "json");
    url.searchParams.set("origin", "*");

    const response = await fetch(url, {
      headers: { "user-agent": "openarc/0.1 (local agent)", accept: "application/json" },
      signal: options.signal ?? AbortSignal.timeout(10_000),
    });
    if (!response.ok) return [];

    const data = (await response.json()) as {
      query?: { search?: Array<{ title: string; snippet: string; pageid: number }> };
    };

    return (data.query?.search ?? []).map((entry) => ({
      title: entry.title,
      url: `https://en.wikipedia.org/?curid=${entry.pageid}`,
      snippet: stripTags(entry.snippet),
      provider: "wikipedia",
    }));
  }
}

export class GoogleNewsSearch implements SearchProvider {
  readonly name = "google-news";

  async search(
    query: string,
    options: { limit?: number; signal?: AbortSignal } = {},
  ): Promise<SearchResult[]> {
    const limit = options.limit ?? 5;
    const url = new URL("https://news.google.com/rss/search");
    url.searchParams.set("q", query);
    url.searchParams.set("hl", "en-US");
    url.searchParams.set("gl", "US");
    url.searchParams.set("ceid", "US:en");

    const response = await fetch(url, {
      headers: { "user-agent": BROWSER_UA },
      signal: options.signal ?? AbortSignal.timeout(10_000),
    });
    if (!response.ok) return [];

    const xml = await response.text();
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, limit);
    const results: SearchResult[] = [];
    for (const item of items) {
      const block = item[1] ?? "";
      const title = stripTags(/<title>([\s\S]*?)<\/title>/.exec(block)?.[1] ?? "");
      const link = /<link>([\s\S]*?)<\/link>/.exec(block)?.[1]?.trim();
      const description = stripTags(/<description>([\s\S]*?)<\/description>/.exec(block)?.[1] ?? "");
      if (!title || !link) continue;
      results.push({
        title,
        url: link,
        snippet: description.slice(0, 400),
        provider: "google-news",
      });
    }
    return results;
  }
}
