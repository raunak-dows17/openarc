import { describe, expect, it } from "vitest";
import type { HardwareProfile, ModelSpec } from "../src/domain/entities";
import {
  kvBytesPerToken,
  planCloudContext,
  planContext,
} from "../src/domain/value-objects/SystemBudget";

const GB = 1024 ** 3;

const M4_16: HardwareProfile = {
  totalRamBytes: 16 * GB,
  cpuModel: "Apple M4",
  platform: "darwin",
  arch: "arm64",
  cores: 10,
};

const QWEN3_8B: ModelSpec = {
  name: "qwen3:8b",
  sizeBytes: 5.23 * GB,
  contextLength: 40_960,
  layers: 36,
  kvHeads: 8,
  headDim: 128,
};

describe("context planning", () => {
  it("computes KV cache from real model metadata", () => {
    // 2 (K+V) * 36 layers * 8 kv heads * 128 dim * 2 bytes = 147,456 bytes/token
    expect(kvBytesPerToken(QWEN3_8B)).toBe(147_456);
  });

  it("picks 8k context for an 8B model on 16 GB", () => {
    const plan = planContext(M4_16, QWEN3_8B);
    expect(plan.numCtx).toBe(8192);
    expect(plan.preferredCap).toBe(8192);
    expect(plan.availableBytes).toBeGreaterThan(3 * GB);
  });

  it("falls back to the 2k floor when the model barely fits in RAM", () => {
    const plan = planContext({ ...M4_16, totalRamBytes: 8 * GB }, QWEN3_8B);
    expect(plan.numCtx).toBe(2048);
    expect(plan.availableBytes).toBe(0);
  });

  it("scales up on large machines but respects the preferred cap", () => {
    const plan = planContext({ ...M4_16, totalRamBytes: 64 * GB }, QWEN3_8B);
    expect(plan.numCtx).toBe(32_768);
    expect(plan.numCtx).toBeLessThanOrEqual(QWEN3_8B.contextLength);
  });

  it("honours an explicit override", () => {
    expect(planContext(M4_16, QWEN3_8B, 2048).numCtx).toBe(2048);
    expect(planContext(M4_16, QWEN3_8B, 99_999).numCtx).toBe(40_960);
  });

  it("never returns less than 2k", () => {
    const huge: ModelSpec = { ...QWEN3_8B, sizeBytes: 30 * GB };
    expect(planContext(M4_16, huge).numCtx).toBe(2048);
  });
});

describe("cloud context planning", () => {
  const CLOUD: ModelSpec = {
    name: "gpt-test",
    sizeBytes: 0,
    contextLength: 128_000,
  };

  it("uses a 32k self-imposed cap instead of local RAM math", () => {
    const plan = planCloudContext(CLOUD);
    expect(plan.numCtx).toBe(32_768);
    expect(plan.kvBytesPerToken).toBe(0);
    expect(plan.weightsBytes).toBe(0);
    expect(plan.rationale).toContain("cloud");
  });

  it("respects a smaller model window and an explicit override", () => {
    expect(planCloudContext({ ...CLOUD, contextLength: 16_000 }).numCtx).toBe(15_360);
    expect(planCloudContext(CLOUD, 8192).numCtx).toBe(8192);
    expect(planCloudContext(CLOUD, 99_999).numCtx).toBe(99_999);
  });

  it("falls back to a 32k window when the provider reports none", () => {
    expect(planCloudContext({ ...CLOUD, contextLength: 0 }).numCtx).toBe(32_768);
  });
});
