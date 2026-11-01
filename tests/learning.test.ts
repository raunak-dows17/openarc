import { describe, expect, it } from "vitest";
import { RecordFeedback } from "../src/application/use-cases/learning/RecordFeedback";
import type { TurnRecord } from "../src/domain/entities";
import { PolicyError } from "../src/domain/errors";
import { decideGrounding } from "../src/domain/services/GroundingGate";
import {
  clampScore,
  feedbackAdjustment,
  isTrusted,
  MAX_SCORE,
  MIN_SCORE,
  TRUSTED_CONFIDENCE,
} from "../src/domain/services/LearningPolicy";
import {
  FakeKnowledgeLedger,
  FakeLearningStore,
  FakeMemoryStore,
  FakeTraceStore,
} from "./helpers/fakes";

const NOW = new Date("2026-11-01T12:00:00Z");
const clock = { now: () => NOW };

function turn(overrides: Partial<TurnRecord> = {}): TurnRecord {
  return {
    id: "turn-1",
    sessionId: "s1",
    model: "qwen3:8b",
    userText: "what is the latest node lts?",
    assistantText: "Node 26 [1].",
    memoryIds: ["m1", "m2"],
    knowledgeIds: ["k1"],
    createdAt: NOW,
    ...overrides,
  };
}

function build(seed: TurnRecord[] = [turn()]) {
  const learning = new FakeLearningStore();
  const memory = new FakeMemoryStore();
  const knowledge = new FakeKnowledgeLedger();
  const trace = new FakeTraceStore();
  for (const entry of seed) learning.turns.push(entry);
  const feedback = new RecordFeedback({ learning, memory, knowledge, trace, clock });
  return { feedback, learning, memory, knowledge, trace };
}

describe("learning policy", () => {
  it("reinforces good turns and decays bad ones", () => {
    const good = feedbackAdjustment("good");
    const bad = feedbackAdjustment("bad");
    expect(good.memory.importance).toBeGreaterThan(0);
    expect(good.knowledge.confidence).toBeGreaterThan(0);
    expect(bad.memory.importance).toBeLessThan(0);
    expect(bad.knowledge.confidence).toBeLessThan(0);
  });

  it("drops a disputed source below the trust line in one rating", () => {
    // Fetched sources are stored at 0.75; one `bad` must force re-verification.
    const disputed = Math.max(0.02, 0.75 + feedbackAdjustment("bad").knowledge.confidence);
    expect(disputed).toBeLessThan(TRUSTED_CONFIDENCE);
  });

  it("keeps scores inside their bounds", () => {
    expect(clampScore(-1)).toBe(MIN_SCORE);
    expect(clampScore(4)).toBe(MAX_SCORE);
    expect(clampScore(Number.NaN)).toBe(MIN_SCORE);
    expect(isTrusted(TRUSTED_CONFIDENCE)).toBe(true);
    expect(isTrusted(TRUSTED_CONFIDENCE - 0.01)).toBe(false);
  });

  it("forces a re-fetch when the only relevant knowledge was disputed", () => {
    const decision = decideGrounding({
      query: "what is the latest node lts",
      enabled: true,
      hits: [{ fresh: true, score: 0.95, confidence: 0.2 }],
    });
    expect(decision).toEqual({ action: "search", reason: "low-confidence" });
  });

  it("still reuses fresh, trusted knowledge", () => {
    const decision = decideGrounding({
      query: "what is the latest node lts",
      enabled: true,
      hits: [{ fresh: true, score: 0.95, confidence: 0.8 }],
    });
    expect(decision).toEqual({ action: "skip", reason: "high-coverage" });
  });
});

describe("record feedback", () => {
  it("applies a good rating to memories, sources, and model stats", async () => {
    const { feedback, learning, memory, knowledge, trace } = build();

    const outcome = await feedback.execute({ sessionId: "s1", rating: "good", note: "exactly right" });

    expect(outcome.memoryAdjusted).toBe(2);
    expect(outcome.knowledgeAdjusted).toBe(1);
    expect(memory.adjustments).toEqual([
      { ids: ["m1", "m2"], delta: feedbackAdjustment("good").memory },
    ]);
    expect(knowledge.confidenceAdjustments).toEqual([
      { ids: ["k1"], delta: feedbackAdjustment("good").knowledge.confidence },
    ]);
    expect(learning.modelOutcomes).toEqual([{ model: "qwen3:8b", win: true, at: NOW }]);
    expect(learning.turns[0]?.rating).toBe("good");
    expect(learning.turns[0]?.note).toBe("exactly right");
    expect(trace.events[0]).toMatchObject({ type: "feedback", rating: "good", turnId: "turn-1" });
  });

  it("applies a bad rating as a dispute and a model loss", async () => {
    const { feedback, learning, memory, knowledge } = build();

    await feedback.execute({ sessionId: "s1", rating: "bad" });

    expect(memory.adjustments[0]?.delta.importance).toBeLessThan(0);
    expect(knowledge.confidenceAdjustments[0]?.delta).toBeLessThan(0);
    expect(learning.modelOutcomes).toEqual([{ model: "qwen3:8b", win: false, at: NOW }]);
  });

  it("rates a specific turn by id", async () => {
    const older = turn({ id: "turn-0", createdAt: new Date(NOW.getTime() - 60_000) });
    const { feedback, learning } = build([older, turn()]);

    await feedback.execute({ sessionId: "s1", rating: "good", turnId: "turn-0" });

    expect(learning.turns.find((entry) => entry.id === "turn-0")?.rating).toBe("good");
    expect(learning.turns.find((entry) => entry.id === "turn-1")?.rating).toBeUndefined();
  });

  it("refuses to rate the same turn twice", async () => {
    const { feedback } = build();
    await feedback.execute({ sessionId: "s1", rating: "good" });

    await expect(feedback.execute({ sessionId: "s1", rating: "bad" })).rejects.toBeInstanceOf(
      PolicyError,
    );
  });

  it("explains when there is nothing to rate", async () => {
    const { feedback } = build([]);
    await expect(feedback.execute({ sessionId: "s1", rating: "good" })).rejects.toThrow(
      /no turn to rate/i,
    );
  });

  it("ignores trace failures without losing the feedback", async () => {
    const learningStore = new FakeLearningStore();
    learningStore.turns.push(turn());
    const isolated = new RecordFeedback({
      learning: learningStore,
      memory: new FakeMemoryStore(),
      knowledge: new FakeKnowledgeLedger(),
      trace: {
        append: async () => {
          throw new Error("disk full");
        },
      },
      clock,
    });

    await expect(isolated.execute({ sessionId: "s1", rating: "good" })).resolves.toBeDefined();
    expect(learningStore.turns[0]?.rating).toBe("good");
  });
});
