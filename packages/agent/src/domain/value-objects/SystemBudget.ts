import type { HardwareProfile, ModelSpec } from "../entities";

const GiB = 1024 ** 3;

export interface ContextPlan {
  numCtx: number;
  kvBytesPerToken: number;
  weightsBytes: number;
  availableBytes: number;
  preferredCap: number;
  rationale: string;
}

/** KV cache cost per token for f16 attention, derived from real model metadata. */
export function kvBytesPerToken(spec: ModelSpec): number {
  const layers = spec.layers ?? 32;
  const kvHeads = spec.kvHeads ?? 8;
  const headDim = spec.headDim ?? 128;
  return 2 * layers * kvHeads * headDim * 2;
}

function parseParameterCount(size?: string): number | undefined {
  if (!size) return undefined;
  const match = /^([\d.]+)\s*([BM])$/i.exec(size.trim());
  if (!match) return undefined;
  const value = Number.parseFloat(match[1] ?? "0");
  return match[2]?.toUpperCase() === "B" ? value * 1e9 : value * 1e6;
}

function estimateWeights(spec: ModelSpec): number {
  if (spec.sizeBytes > 0) return spec.sizeBytes;
  const params = parseParameterCount(spec.parameterSize);
  if (params) return params * 0.65; // ~q4 weights + overhead
  return 5 * GiB;
}

function preferredCapFor(totalRamBytes: number): number {
  if (totalRamBytes < 12 * GiB) return 4096;
  if (totalRamBytes < 24 * GiB) return 8192;
  if (totalRamBytes < 48 * GiB) return 16384;
  return 32768;
}

/**
 * Local models are fast only when the context is small enough to stay resident.
 * We reserve the OS, this app, the embedding model and a safety margin, then
 * give whatever is left to the KV cache.
 */
export function planContext(
  hardware: HardwareProfile,
  spec: ModelSpec,
  overrideNumCtx = 0,
): ContextPlan {
  const reserved =
    4 * GiB + // OS + desktop
    1.5 * GiB + // node, twitter... err, openarc, SQLite, React
    0.45 * GiB + // embedding model
    1 * GiB; // safety margin

  const weightsBytes = estimateWeights(spec);
  const perToken = kvBytesPerToken(spec);
  const availableBytes = Math.max(0, hardware.totalRamBytes - reserved - weightsBytes);
  const preferredCap = preferredCapFor(hardware.totalRamBytes);
  const maxByRam = Math.floor(availableBytes / perToken);
  const modelMax = spec.contextLength > 0 ? spec.contextLength : 8192;

  let numCtx = Math.min(maxByRam, modelMax, preferredCap);
  numCtx = Math.floor(numCtx / 1024) * 1024;
  numCtx = Math.max(2048, Math.min(numCtx, 32768));

  if (overrideNumCtx > 0) {
    numCtx = Math.max(1024, Math.min(overrideNumCtx, modelMax));
  }

  const rationale =
    `${(hardware.totalRamBytes / GiB).toFixed(0)} GB RAM · ` +
    `model ${(weightsBytes / GiB).toFixed(1)} GB · ` +
    `kv ${(perToken / 1024).toFixed(0)} KB/token · ` +
    `headroom ${(availableBytes / GiB).toFixed(1)} GB · ` +
    `cap ${preferredCap}`;

  return { numCtx, kvBytesPerToken: perToken, weightsBytes, availableBytes, preferredCap, rationale };
}

/**
 * Cloud models have no local KV cache, so only the model's window and a
 * deliberate self-imposed cap matter. Keeping the cap at 32k matches the
 * project's "small context" philosophy and keeps token costs predictable.
 */
export function planCloudContext(spec: ModelSpec, overrideNumCtx = 0): ContextPlan {
  const modelMax = spec.contextLength > 0 ? spec.contextLength : 32_768;
  const preferredCap = 32_768;
  let numCtx = Math.min(modelMax, preferredCap);
  numCtx = Math.floor(numCtx / 1024) * 1024;
  numCtx = Math.max(2048, numCtx);

  if (overrideNumCtx > 0) {
    numCtx = Math.max(1024, Math.min(overrideNumCtx, modelMax));
  }

  return {
    numCtx,
    kvBytesPerToken: 0,
    weightsBytes: 0,
    availableBytes: 0,
    preferredCap,
    rationale: `cloud · model window ${modelMax} · cap ${preferredCap}`,
  };
}
