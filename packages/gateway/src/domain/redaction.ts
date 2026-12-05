/**
 * Reversible PII redaction.
 *
 * The gateway replaces sensitive spans with stable placeholders such as
 * `[[EMAIL_1]]` before a prompt leaves the machine, then restores the original
 * values in the model's reply. The same value always maps to the same
 * placeholder, so the model can still reason about "the email" coherently.
 *
 * Detection is deliberately conservative: a pattern only fires when a validator
 * agrees (Luhn for cards, octet range for IPs, digit counts for phones). Names
 * and addresses are not detected — that needs a model, and a wrong guess is
 * worse than a miss.
 */

export type PiiKind =
  | "EMAIL"
  | "CARD"
  | "NATIONAL_ID"
  | "PHONE"
  | "IP"
  | "IBAN"
  | "PAN"
  | "SECRET";

interface Detector {
  kind: PiiKind;
  pattern: RegExp;
  /** Return the span to redact, or undefined to leave the match alone. */
  validate?: (match: RegExpExecArray) => string | undefined;
}

const DIGITS = /\d/g;

function digitsOf(value: string): string {
  return value.match(DIGITS)?.join("") ?? "";
}

export function luhnValid(value: string): boolean {
  const digits = digitsOf(value);
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = Number(digits[index]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

function validIp(match: RegExpExecArray): string | undefined {
  const value = match[0];
  const octets = value.split(".").map(Number);
  return octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255)
    ? value
    : undefined;
}

function validIban(match: RegExpExecArray): string | undefined {
  const value = match[0].replace(/\s/g, "");
  if (value.length < 15 || value.length > 34) return undefined;
  // Mod-97 check, as specified by ISO 13616.
  const rearranged = `${value.slice(4)}${value.slice(0, 4)}`;
  const numeric = rearranged.replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  let remainder = 0;
  for (const digit of numeric) remainder = (remainder * 10 + Number(digit)) % 97;
  return remainder === 1 ? match[0] : undefined;
}

/** Order matters: the most specific pattern must win at the same position. */
const DETECTORS: Detector[] = [
  {
    kind: "EMAIL",
    pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  },
  {
    kind: "SECRET",
    pattern:
      /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,})\b/g,
  },
  {
    kind: "SECRET",
    pattern: /\b(?:api[_-]?key|secret|token|password|passwd)\b(\s*[:=]\s*["']?)([A-Za-z0-9._-]{12,})/gi,
    validate: (match) => match[2],
  },
  {
    kind: "IBAN",
    pattern: /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g,
    validate: validIban,
  },
  {
    kind: "PAN",
    pattern: /\b[A-Z]{5}\d{4}[A-Z]\b/g,
  },
  {
    kind: "CARD",
    pattern: /\b(?:\d[ -]?){12,18}\d\b/g,
    validate: (match) => (luhnValid(match[0]) ? match[0] : undefined),
  },
  {
    kind: "NATIONAL_ID",
    pattern: /\b[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}\b/g,
  },
  {
    kind: "PHONE",
    pattern: /(?<![\d.-])(?:\+\d{1,3}[ -]?)?(?:\(\d{2,4}\)[ -]?)?\d{3,5}(?:[ -]\d{3,5})(?:[ -]\d{2,4})?(?![\d-])/g,
    validate: (match) => {
      const digits = digitsOf(match[0]);
      if (digits.length < 10 || digits.length > 15) return undefined;
      // A bare run of digits with no country code or separator is more likely an id.
      if (!/[+() -]/.test(match[0])) return undefined;
      return match[0];
    },
  },
  {
    kind: "IP",
    pattern: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
    validate: validIp,
  },
];

export interface RedactionResult {
  text: string;
  /** placeholder -> original value */
  map: Map<string, string>;
  count: number;
  kinds: Record<string, number>;
}

export function placeholderFor(kind: PiiKind, index: number): string {
  return `[[${kind}_${index}]]`;
}

export class Redactor {
  redact(text: string): RedactionResult {
    const map = new Map<string, string>();
    const kinds: Record<string, number> = {};
    const byValue = new Map<string, string>();
    let output = "";
    let cursor = 0;
    let count = 0;

    while (cursor < text.length) {
      let best: { start: number; end: number; kind: PiiKind; value: string } | undefined;

      for (const detector of DETECTORS) {
        detector.pattern.lastIndex = cursor;
        const match = detector.pattern.exec(text);
        if (!match) continue;
        const value = detector.validate ? detector.validate(match) : match[0];
        if (value === undefined) continue;
        const start = match.index + match[0].indexOf(value);
        const end = start + value.length;
        if (!best || start < best.start || (start === best.start && end > best.end)) {
          best = { start, end, kind: detector.kind, value };
        }
      }

      if (!best) {
        output += text.slice(cursor);
        break;
      }

      output += text.slice(cursor, best.start);
      let placeholder = byValue.get(best.value);
      if (!placeholder) {
        const index = (kinds[best.kind] ?? 0) + 1;
        kinds[best.kind] = index;
        placeholder = placeholderFor(best.kind, index);
        byValue.set(best.value, placeholder);
        map.set(placeholder, best.value);
      }
      output += placeholder;
      count += 1;
      cursor = best.end;
    }

    return { text: output, map, count, kinds };
  }
}

const PLACEHOLDER = /\[\[[A-Z_]+_\d+\]\]/g;

/**
 * Restores placeholders in a stream. A placeholder can be split across chunks,
 * so any trailing text that could still be the start of one is held back until
 * it is resolved or the stream ends.
 */
export class PlaceholderRestorer {
  private pending = "";

  constructor(private readonly map: Map<string, string>) {}

  push(chunk: string): string {
    const combined = this.pending + chunk;
    const holdFrom = this.holdIndex(combined);
    const ready = holdFrom === -1 ? combined : combined.slice(0, holdFrom);
    this.pending = holdFrom === -1 ? "" : combined.slice(holdFrom);
    return this.restore(ready);
  }

  flush(): string {
    const remaining = this.pending;
    this.pending = "";
    return this.restore(remaining);
  }

  /** Index of a trailing fragment that might grow into a placeholder. */
  private holdIndex(value: string): number {
    const open = value.lastIndexOf("[[");
    if (open === -1) return -1;
    if (value.indexOf("]]", open) !== -1) return -1;
    // Only hold back a plausible prefix; "[[" alone is enough to wait for more.
    const fragment = value.slice(open);
    return fragment.length > 24 ? -1 : open;
  }

  private restore(value: string): string {
    if (this.map.size === 0) return value;
    return value.replace(PLACEHOLDER, (placeholder) => this.map.get(placeholder) ?? placeholder);
  }
}
