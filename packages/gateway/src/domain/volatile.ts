/**
 * Volatile prompts must never be answered from cache: "what is the latest
 * release" and "the price of X right now" are only correct at the moment they
 * were fetched. These cues are the same idea as the v1 agent's freshness
 * policy, reduced to a cheap text test.
 */
const VOLATILE_CUES: RegExp[] = [
  /\b(latest|today|tonight|yesterday|tomorrow|this (week|month|year)|right now|currently)\b/i,
  /\b(now|current|live|breaking|recent|upcoming)\b/i,
  /\b(news|headlines|weather|forecast|temperature)\b/i,
  /\b(price|cost|stock|share price|market cap|exchange rate|rate today)\b/i,
  /\b(score|scores|standings|fixture|results)\b/i,
  /\b(what time|what date|what day)\b/i,
  /\b(release|released|version|changelog|update)\b.*\b(latest|new|recent)\b/i,
  /\b(20\d{2})\b/,
];

export function isVolatile(text: string): boolean {
  return VOLATILE_CUES.some((cue) => cue.test(text));
}

/** Extra TTL safety: some words only matter together with a request for change. */
export function volatileReason(text: string): string | undefined {
  for (const cue of VOLATILE_CUES) {
    const match = cue.exec(text);
    if (match) return match[0].toLowerCase();
  }
  return undefined;
}
