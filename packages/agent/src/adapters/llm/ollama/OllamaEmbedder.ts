import { ProviderError } from "../../../domain/errors";
import type { Embedder } from "../../../domain/ports/chat";

export class OllamaEmbedder implements Embedder {
  readonly dimensions: number;

  constructor(
    private readonly baseUrl: string,
    readonly model: string,
    dimensions = 768,
  ) {
    this.dimensions = dimensions;
  }

  async available(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/api/tags`, {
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
    try {
      const response = await fetch(`${this.baseUrl}/api/embed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(30_000),
        body: JSON.stringify({ model: this.model, input: texts }),
      });
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new ProviderError(
          `Embedding model "${this.model}" failed (${response.status}).`,
          `Install it with \`ollama pull ${this.model}\`, or set embed.enabled = false. ${body.slice(0, 200)}`,
        );
      }
      const data = (await response.json()) as { embeddings?: number[][] };
      return (data.embeddings ?? []).map((vector) => Float32Array.from(vector));
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(`Could not reach the embedding model "${this.model}".`, undefined, {
        cause: error,
      });
    }
  }
}
