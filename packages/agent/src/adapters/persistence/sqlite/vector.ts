export function encodeVector(vector: Float32Array): Uint8Array {
  const copy = new Float32Array(vector);
  return new Uint8Array(copy.buffer);
}

export function decodeVector(value: unknown): Float32Array | undefined {
  if (!value) return undefined;
  if (value instanceof Uint8Array) {
    const copy = new Uint8Array(value);
    return new Float32Array(copy.buffer);
  }
  if (value instanceof ArrayBuffer) return new Float32Array(value.slice(0));
  return undefined;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  const length = Math.min(a.length, b.length);
  if (length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

const STOP_WORDS = new Set([
  "the", "a", "an", "and", "or", "but", "if", "then", "of", "to", "in", "on", "for", "with",
  "is", "are", "was", "were", "be", "been", "it", "this", "that", "these", "those", "i", "you",
  "we", "they", "me", "my", "your", "what", "which", "who", "how", "why", "when", "where",
  "do", "does", "did", "can", "could", "should", "would", "about", "at", "by", "from", "as",
]);

export function ftsQuery(query: string): string | undefined {
  const tokens = (query.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu) ?? [])
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token))
    .slice(0, 16);
  if (tokens.length === 0) return undefined;
  return tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(" OR ");
}

/** Older memories fade; importance keeps durable facts alive. */
export function recencyScore(date: Date, now: Date, halfLifeDays = 30): number {
  const ageDays = Math.max(0, (now.getTime() - date.getTime()) / 86_400_000);
  return Math.pow(0.5, ageDays / halfLifeDays);
}
