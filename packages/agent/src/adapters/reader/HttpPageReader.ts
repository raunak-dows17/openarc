import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import type { PageContent } from "../../domain/entities";
import { ProviderError } from "../../domain/errors";
import type { PageReader } from "../../domain/ports/platform";
import { BROWSER_UA } from "../search/html";

const MAX_CHARS = 12_000;
const MAX_HTML_BYTES = 2_500_000;

const turndown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
});

function assertPublicUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ProviderError(`Not a valid URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ProviderError("Only http(s) URLs can be read.");
  }
  const host = url.hostname.toLowerCase();
  const privateHost =
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host.startsWith("[") ||
    /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
  if (privateHost) {
    throw new ProviderError("Refusing to fetch a private or loopback address.");
  }
  return url;
}

export class HttpPageReader implements PageReader {
  async read(url: string, options: { signal?: AbortSignal } = {}): Promise<PageContent> {
    const target = assertPublicUrl(url);
    const signal = options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(15_000)])
      : AbortSignal.timeout(15_000);

    let response: Response;
    try {
      response = await fetch(target, {
        headers: {
          "user-agent": BROWSER_UA,
          accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
          "accept-language": "en-US,en;q=0.9",
        },
        redirect: "follow",
        signal,
      });
    } catch (error) {
      throw new ProviderError(`Could not fetch ${target.hostname}.`, undefined, { cause: error });
    }

    if (!response.ok) {
      throw new ProviderError(`${target.hostname} returned ${response.status}.`);
    }

    const contentType = response.headers.get("content-type") ?? "";
    const fetchedAt = new Date();

    if (!/html|xml/i.test(contentType)) {
      const text = (await response.text()).slice(0, MAX_CHARS);
      return {
        url: target.toString(),
        title: target.hostname,
        markdown: text,
        fetchedAt,
        truncated: text.length >= MAX_CHARS,
      };
    }

    const html = (await response.text()).slice(0, MAX_HTML_BYTES);
    const { document } = parseHTML(html);

    for (const selector of ["script", "style", "noscript", "svg", "iframe", "nav", "footer", "aside", "form"]) {
      for (const element of [...document.querySelectorAll(selector)]) element.remove();
    }

    let title = document.title?.trim() || target.hostname;
    let htmlContent = "";
    let description = "";

    try {
      const reader = new Readability(document as unknown as ConstructorParameters<typeof Readability>[0], {
        charThreshold: 200,
      });
      const article = reader.parse();
      if (article) {
        title = article.title?.trim() || title;
        htmlContent = article.content ?? "";
        description = article.excerpt ?? "";
      }
    } catch {
      // fall through to the raw body
    }

    if (!htmlContent) {
      const meta = document.querySelector('meta[name="description"]');
      description = meta?.getAttribute("content") ?? "";
      htmlContent = document.body?.innerHTML ?? html;
    }

    let markdown = "";
    try {
      markdown = turndown.turndown(htmlContent);
    } catch {
      markdown = document.body?.textContent ?? "";
    }
    markdown = markdown.replace(/\n{3,}/g, "\n\n").trim();
    if (markdown.length < 200 && description) {
      markdown = `${description}\n\n${markdown}`;
    }

    const truncated = markdown.length > MAX_CHARS;
    return {
      url: target.toString(),
      title,
      markdown: truncated ? markdown.slice(0, MAX_CHARS) : markdown,
      fetchedAt,
      truncated,
    };
  }
}
