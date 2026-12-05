/**
 * Vector helpers for the semantic cache. Ported from the v1 agent
 * (`packages/agent/src/adapters/persistence/sqlite/vector.ts`) so the two
 * packages stay independent.
 */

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
  for (let index = 0; index < length; index += 1) {
    const x = a[index] ?? 0;
    const y = b[index] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
