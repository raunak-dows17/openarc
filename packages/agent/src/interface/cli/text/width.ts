/**
 * Small display-width helpers. Ink measures the rendered string, so wrapping
 * must account for wide glyphs and zero-width combining marks as well as ANSI
 * styling. These utilities are deliberately dependency-free.
 */

const ZERO_WIDTH = /[\u0300-\u036f\u200b-\u200f\u20d0-\u20ff\ufe00-\ufe0f\uFEFF]/;

function isWide(code: number): boolean {
  return (
    code >= 0x1100 &&
    (code <= 0x115f ||
      code === 0x2329 ||
      code === 0x232a ||
      (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1faff) ||
      (code >= 0x20000 && code <= 0x3fffd))
  );
}

export function charWidth(char: string): number {
  if (ZERO_WIDTH.test(char)) return 0;
  const code = char.codePointAt(0) ?? 0;
  return isWide(code) ? 2 : 1;
}

export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += charWidth(char);
  return width;
}

export function truncate(text: string, width: number, ellipsis = "…"): string {
  if (width <= 0) return "";
  if (displayWidth(text) <= width) return text;
  const budget = Math.max(0, width - displayWidth(ellipsis));
  let out = "";
  let used = 0;
  for (const char of text) {
    const next = charWidth(char);
    if (used + next > budget) break;
    out += char;
    used += next;
  }
  return `${out}${ellipsis}`;
}

export function padEnd(text: string, width: number): string {
  return `${text}${" ".repeat(Math.max(0, width - displayWidth(text)))}`;
}

export function padStart(text: string, width: number): string {
  return `${" ".repeat(Math.max(0, width - displayWidth(text)))}${text}`;
}

/**
 * Word-wrap a plain string. Explicit newlines are preserved. Long words are
 * broken rather than overflowing the viewport.
 */
export function wrapText(text: string, width: number): string[] {
  if (width < 1) return [text];
  const out: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (paragraph === "") {
      out.push("");
      continue;
    }
    let line = "";
    let lineWidth = 0;
    for (const word of paragraph.split(/(\s+)/)) {
      if (word === "") continue;
      const wordWidth = displayWidth(word);
      if (wordWidth > width) {
        if (line.trim()) {
          out.push(line.trimEnd());
          line = "";
          lineWidth = 0;
        }
        for (const char of word) {
          const next = charWidth(char);
          if (lineWidth + next > width) {
            out.push(line);
            line = "";
            lineWidth = 0;
          }
          line += char;
          lineWidth += next;
        }
        continue;
      }
      if (lineWidth + wordWidth > width && line.trim()) {
        out.push(line.trimEnd());
        line = word.startsWith(" ") ? "" : word;
        lineWidth = word.startsWith(" ") ? 0 : wordWidth;
      } else {
        line += word;
        lineWidth += wordWidth;
      }
    }
    out.push(line.trimEnd());
  }
  return out.length > 0 ? out : [""];
}
