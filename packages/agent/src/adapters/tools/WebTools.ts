import { z } from "zod";
import type { Tool } from "../../domain/ports/platform";
import type { PageReader, SearchProvider } from "../../domain/ports/platform";
import { defineTool } from "./defineTool";

export function webTools(deps: { search: SearchProvider; reader: PageReader }): Tool[] {
  const webSearch = defineTool({
    name: "web_search",
    title: "Search the web",
    description:
      "Search the public web with DuckDuckGo (no API key). Use for anything factual, current, or outside the conversation. " +
      "Do NOT use for greetings, file operations, or questions already answered by fresh <evidence>. " +
      "Returns titles, URLs and snippets. Follow up with web_open to read a promising page.",
    schema: z.object({
      query: z.string().min(2).max(300).describe("Short, broad search query. No quotes or site: operators needed."),
      limit: z.number().int().min(1).max(10).optional().describe("Number of results. Default 5."),
    }),
    permissions: ["network"],
    timeoutMs: 20_000,
    maxOutputChars: 3000,
    examples: ['{"query": "latest Node.js LTS version"}'],
    async execute(input) {
      const results = await deps.search.search(input.query, { limit: input.limit ?? 5 });
      const lines = [`Search results for "${input.query}":`];
      for (const [index, result] of results.entries()) {
        lines.push(
          `${index + 1}. ${result.title}\n   ${result.url}\n   ${result.snippet || "(no snippet)"}`,
        );
      }
      return { summary: lines.join("\n") };
    },
  });

  const webOpen = defineTool({
    name: "web_open",
    title: "Open a web page",
    description:
      "Fetch a public web page and convert it to clean markdown. Use after web_search, or when the user gives a URL. " +
      "Private and loopback addresses are blocked. Large pages are truncated.",
    schema: z.object({
      url: z.string().url().describe("Absolute http(s) URL."),
    }),
    permissions: ["network"],
    timeoutMs: 25_000,
    maxOutputChars: 9000,
    examples: ['{"url": "https://nodejs.org/en/about/previous-releases"}'],
    async execute(input, context) {
      const page = await deps.reader.read(input.url, { signal: context.signal });
      const truncated = page.truncated ? "\n\n… [page truncated]" : "";
      return {
        summary: `# ${page.title}\n${page.url}\n\n${page.markdown}${truncated}`,
      };
    },
  });

  return [webSearch, webOpen];
}
