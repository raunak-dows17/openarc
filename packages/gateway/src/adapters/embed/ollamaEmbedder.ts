import type { Embedder } from "../../domain/ports";

export interface OllamaEmbedderOptions {
  baseUrl: string;
  model: string;
  timeoutMs?: number;
}

/** Local embeddings via Ollama's `/api/embed`. Used only for cache similarity. */
export class OllamaEmbedder implements Embedder {
  readonly model: string;

  constructor(private readonly options: OllamaEmbedderOptions) {
    this.model = options.model;
  }

  async available(): Promise<boolean> {
    try {
      const response = await fetch(`${this.options.baseUrl}/api/tags`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) return false;
      const data = (await response.json()) as { models?: Array<{ name: string }> };
      return (data.models ?? []).some(
        (entry) => entry.name === this.model || entry.name.startsWith(`${this.model}:`),
      );
    } catch {
      return false;
    }
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    const response = await fetch(`${this.options.baseUrl}/api/embed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 30_000),
      body: JSON.stringify({ model: this.model, input: texts }),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`Embedding model "${this.model}" failed (${response.status}). ${body.slice(0, 200)}`);
    }
    const data = (await response.json()) as { embeddings?: number[][] };
    return (data.embeddings ?? []).map((vector) => Float32Array.from(vector));
  }
}
