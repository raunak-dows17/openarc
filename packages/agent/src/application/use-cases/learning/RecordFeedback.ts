import type { FeedbackRating, TurnRecord } from "../../../domain/entities";
import { PolicyError } from "../../../domain/errors";
import type { KnowledgeLedger, MemoryStore } from "../../../domain/ports/memory";
import type { Clock, LearningStore, TraceStore } from "../../../domain/ports/platform";
import { feedbackAdjustment } from "../../../domain/services/LearningPolicy";

export interface FeedbackInput {
  sessionId: string;
  rating: FeedbackRating;
  note?: string;
  turnId?: string;
}

export interface FeedbackOutcome {
  turn: TurnRecord;
  memoryAdjusted: number;
  knowledgeAdjusted: number;
}

export interface FeedbackDeps {
  learning: LearningStore;
  memory: MemoryStore;
  knowledge: KnowledgeLedger;
  trace: TraceStore;
  clock: Clock;
}

/**
 * Feedback is applied exactly once per turn. A "bad" rating decays the episode
 * and disputes the evidence so the grounding gate re-verifies it next time.
 */
export class RecordFeedback {
  constructor(private readonly deps: FeedbackDeps) {}

  async execute(input: FeedbackInput): Promise<FeedbackOutcome> {
    const turn = input.turnId
      ? await this.deps.learning.byId(input.turnId)
      : await this.deps.learning.lastTurn(input.sessionId);

    if (!turn) {
      throw new PolicyError(
        "There is no turn to rate in this session yet.",
        "Ask a question first, then rate the answer with /good or /bad.",
      );
    }
    if (turn.rating) {
      throw new PolicyError(
        `That turn is already rated ${turn.rating}.`,
        "Feedback is applied once so the signal stays honest. Start a new turn to rate again.",
      );
    }

    const now = this.deps.clock.now();
    const rated = await this.deps.learning.rateTurn(
      turn.id,
      input.rating,
      input.note,
      now,
    );
    if (!rated) {
      throw new PolicyError("That turn was rated moments ago.", "Start a new turn to rate again.");
    }

    const adjustment = feedbackAdjustment(input.rating);
    await this.deps.memory.adjust(turn.memoryIds, adjustment.memory);
    await this.deps.knowledge.adjustConfidence(turn.knowledgeIds, adjustment.knowledge.confidence);
    await this.deps.learning.recordModelOutcome(turn.model, { win: input.rating === "good" }, now);

    await this.deps.trace
      .append(turn.sessionId, {
        type: "feedback",
        turnId: turn.id,
        rating: input.rating,
        ...(input.note ? { note: input.note } : {}),
        model: turn.model,
        memoryIds: turn.memoryIds,
        knowledgeIds: turn.knowledgeIds,
        adjustment,
        at: now.toISOString(),
      })
      .catch(() => undefined);

    return {
      turn: { ...turn, rating: input.rating, ratedAt: now },
      memoryAdjusted: turn.memoryIds.length,
      knowledgeAdjusted: turn.knowledgeIds.length,
    };
  }
}
