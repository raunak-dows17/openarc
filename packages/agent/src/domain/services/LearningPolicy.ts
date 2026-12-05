import type { FeedbackRating } from "../entities";

export interface FeedbackAdjustment {
  memory: { importance: number; confidence: number };
  knowledge: { confidence: number };
}

const EFFECTS: Record<FeedbackRating, FeedbackAdjustment> = {
  // A good answer reinforces the memories and sources it leaned on.
  good: {
    memory: { importance: 0.06, confidence: 0.04 },
    knowledge: { confidence: 0.05 },
  },
  // A bad answer decays the episode hard and disputes the sources enough that
  // the grounding gate will re-verify them on the next relevant question.
  // Fetched sources start at 0.75 and trust is 0.35, so -0.45 crosses the line
  // once: a user contradiction outweighs a single fetch.
  bad: {
    memory: { importance: -0.15, confidence: -0.12 },
    knowledge: { confidence: -0.45 },
  },
};

export const MIN_SCORE = 0.02;
export const MAX_SCORE = 1;
/** Below this, a knowledge entry is treated as disputed and forces a re-fetch. */
export const TRUSTED_CONFIDENCE = 0.35;

export function feedbackAdjustment(rating: FeedbackRating): FeedbackAdjustment {
  return EFFECTS[rating];
}

export function clampScore(value: number): number {
  if (!Number.isFinite(value)) return MIN_SCORE;
  return Math.min(MAX_SCORE, Math.max(MIN_SCORE, value));
}

export function isTrusted(confidence: number): boolean {
  return confidence >= TRUSTED_CONFIDENCE;
}
