import { displayWidth, wrapText } from "./width";

export type Tone = "default" | "accent" | "muted" | "success" | "warning" | "danger" | "code";

export interface Span {
  text: string;
  bold?: boolean;
  italic?: boolean;
  dim?: boolean;
  tone?: Tone;
}

export interface Line {
  spans: Span[];
  /** Used to keep wrapped continuation lines aligned. */
  gutter?: string;
}

function span(text: string, extra: Omit<Span, "text"> = {}): Span {
  return { ...extra, text };
}

function pushText(spans: Span[], text: string, extra: Omit<Span, "text"> = {}): void {
  if (!text) return;
  const last = spans[spans.length - 1];
  if (last && JSON.stringify({ ...last, text: "" }) === JSON.stringify({ ...extra, text: "" })) {
    last.text += text;
    return;
  }
  spans.push(span(text, extra));
}

/** Parse inline markdown into styled spans. Intentionally small and predictable. */
export function parseInline(text: string): Span[] {
  const spans: Span[] = [];
  let index = 0;
  let plainStart = 0;

  const flushPlain = (end: number) => {
    if (end > plainStart) pushText(spans, text.slice(plainStart, end));
  };

  while (index < text.length) {
    if (text.startsWith("**", index)) {
      const close = text.indexOf("**", index + 2);
      if (close > index + 2) {
        flushPlain(index);
        spans.push(span(text.slice(index + 2, close), { bold: true }));
        index = close + 2;
        plainStart = index;
        continue;
      }
    }
    if (text[index] === "`") {
      const close = text.indexOf("`", index + 1);
      if (close > index + 1) {
        flushPlain(index);
        spans.push(span(text.slice(index + 1, close), { tone: "code" }));
        index = close + 1;
        plainStart = index;
        continue;
      }
    }
    if (text[index] === "*" && text[index + 1] !== "*") {
      const close = text.indexOf("*", index + 1);
      if (close > index + 1) {
        flushPlain(index);
        spans.push(span(text.slice(index + 1, close), { italic: true }));
        index = close + 1;
        plainStart = index;
        continue;
      }
    }
    if (text[index] === "[") {
      const close = text.indexOf("]", index + 1);
      if (close > index && text[close + 1] === "(") {
        const end = text.indexOf(")", close + 2);
        if (end > close + 2) {
          flushPlain(index);
          const label = text.slice(index + 1, close);
          const url = text.slice(close + 2, end);
          spans.push(span(label, { tone: "accent" }));
          spans.push(span(` (${url})`, { dim: true }));
          index = end + 1;
          plainStart = index;
          continue;
        }
      }
    }
    index += 1;
  }
  flushPlain(text.length);
  return spans.length > 0 ? spans : [span("")];
}

/** Wrap styled spans to a display width, keeping continuation lines aligned. */
export function wrapSpans(spans: Span[], width: number, gutter = ""): Line[] {
  const gutterWidth = displayWidth(gutter);
  const contentWidth = Math.max(4, width - gutterWidth);
  const lines: Line[] = [];
  let current: Span[] = [];
  let used = 0;

  const flush = () => {
    lines.push({ spans: current.length > 0 ? current : [span("")], gutter });
    current = [];
    used = 0;
  };

  for (const item of spans) {
    for (const char of item.text) {
      if (char === "\n") {
        flush();
        continue;
      }
      const charWidth = displayWidth(char);
      if (used + charWidth > contentWidth) flush();
      pushText(current, char, item);
      used += charWidth;
    }
  }
  flush();
  return lines;
}

function rule(width: number): Line {
  return { spans: [span("─".repeat(Math.max(4, width)), { dim: true })] };
}

function blockLine(spans: Span[], width: number, gutter = ""): Line[] {
  return wrapSpans(spans, width, gutter);
}

/**
 * Render a practical subset of Markdown as styled lines: headings, lists,
 * quotes, fenced code, simple tables, rules, links, bold, italic, and inline
 * code. Tables and code blocks get box-drawing gutters for terminal legibility.
 */
export function markdownLines(text: string, width: number): Line[] {
  const lines: Line[] = [];
  const source = text.replace(/\r\n/g, "\n").replace(/\t/g, "  ").split("\n");
  let inCode = false;
  let codeLanguage = "";

  for (const raw of source) {
    if (raw.trimStart().startsWith("```")) {
      if (!inCode) {
        inCode = true;
        codeLanguage = raw.trim().slice(3).trim();
        const label = codeLanguage ? ` ${codeLanguage} ` : "";
        lines.push({
          spans: [
            span("┌", { dim: true }),
            span(label || " code ", { dim: true, tone: "muted" }),
            span("─".repeat(Math.max(0, width - 4 - displayWidth(label))), { dim: true }),
          ],
        });
      } else {
        inCode = false;
        codeLanguage = "";
        lines.push({ spans: [span("└" + "─".repeat(Math.max(2, width - 2)), { dim: true })] });
      }
      continue;
    }

    if (inCode) {
      const clipped = wrapText(raw || " ", Math.max(4, width - 2))[0] ?? "";
      lines.push({
        spans: [
          span("│ ", { dim: true, tone: "muted" }),
          span(clipped, { tone: "code" }),
        ],
      });
      continue;
    }

    if (raw.trim() === "") {
      lines.push({ spans: [span("")] });
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(raw);
    if (heading) {
      lines.push(
        ...blockLine(
          [span(`${heading[1]?.length === 1 ? "▌ " : ""}${heading[2] ?? ""}`, { bold: true, tone: "accent" })],
          width,
        ),
      );
      continue;
    }

    if (/^(\s*)([-*_])(\s*\2){2,}\s*$/.test(raw)) {
      lines.push(rule(width));
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(raw);
    if (quote) {
      lines.push(
        ...blockLine(
          [span(quote[1] ?? "", { dim: true, italic: true })],
          width,
          "│ ",
        ),
      );
      continue;
    }

    const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(raw);
    if (bullet) {
      const indent = Math.min(6, (bullet[1] ?? "").length);
      lines.push(
        ...blockLine(
          [span("• ", { tone: "accent" }), ...parseInline(bullet[2] ?? "")],
          width,
          `${" ".repeat(indent)}  `,
        ),
      );
      continue;
    }

    const numbered = /^(\s*)(\d+[.)])\s+(.*)$/.exec(raw);
    if (numbered) {
      const indent = Math.min(6, (numbered[1] ?? "").length);
      lines.push(
        ...blockLine(
          [span(`${numbered[2] ?? ""} `, { tone: "accent" }), ...parseInline(numbered[3] ?? "")],
          width,
          " ".repeat(indent),
        ),
      );
      continue;
    }

    const table = raw.trim();
    if (table.startsWith("|") && table.endsWith("|")) {
      if (/^\|[\s:|-]+\|$/.test(table)) continue;
      const cells = table
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim());
      lines.push(
        ...blockLine(
          [
            span("│ ", { dim: true }),
            ...cells.flatMap((cell, position) => [
              ...(position > 0 ? [span(" │ ", { dim: true })] : []),
              ...parseInline(cell),
            ]),
          ],
          width,
        ),
      );
      continue;
    }

    lines.push(...blockLine(parseInline(raw), width));
  }

  return lines;
}
