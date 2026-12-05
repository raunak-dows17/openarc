import { classifyQueryKind } from "../value-objects/Freshness";
import { isTrusted } from "./LearningPolicy";

export interface GroundingHit {
  fresh: boolean;
  score: number;
  /** Confidence in the stored claim. Disputed entries force a re-fetch. */
  confidence?: number;
}

export interface GroundingDecision {
  action: "skip" | "search";
  reason:
    | "fresh-memory"
    | "stale-memory"
    | "no-memory"
    | "low-confidence"
    | "conversational"
    | "disabled"
    | "forced"
    | "high-coverage";
}

const CONVERSATIONAL =
  /^(hi|hey|hello|yo|sup|thanks|thank you|ty|ok|okay|cool|nice|got it|good (morning|evening|night)|bye|goodbye|see ya|how are you)( there| again| friend| all| everyone| arc)?[\s!.,?]*$/i;

const OPERATIONAL =
  /\b(run|execute|read|open|edit|write|save|list|show me (the )?files?|what did i say|remember that|forget that|my name is|call me|remember my)\b/i;

/** Chat requests that need no web evidence: greetings, jokes, self-description. */
const CHAT_REQUEST =
  /\b(say|tell me|give me|write me|share)\b.*\b(hi|hello|greeting|joke|poem|haiku|story|compliment)\b/i;
const SELF_DESCRIPTION =
  /^(who are you|what can you do|what do you do|how are you|what'?s up|introduce yourself|tell me about yourself)[\s!.,?]*$/i;

/** Turns that should not pay the latency cost of a web round trip. */
export function isConversational(query: string): boolean {
  const trimmed = query.trim();
  if (trimmed.startsWith("/")) return true;
  if (trimmed.length < 3) return true;
  if (CONVERSATIONAL.test(trimmed)) return true;
  if (SELF_DESCRIPTION.test(trimmed)) return true;
  if (CHAT_REQUEST.test(trimmed)) {
    // A creative request is conversational, but "tell me the latest news" is not.
    return classifyQueryKind(trimmed) !== "volatile";
  }
  // Short imperatives aimed at the local machine, not the web.
  if (trimmed.split(/\s+/).length <= 6 && OPERATIONAL.test(trimmed)) return true;
  return false;
}

/**
 * The 24-hour rule lives here: if every relevant knowledge entry is fresh and
 * one of them covers the query well, skip the web. Otherwise fetch.
 */
export function decideGrounding(input: {
  query: string;
  enabled: boolean;
  force?: boolean;
  hits: GroundingHit[];
  minCoverage?: number;
}): GroundingDecision {
  if (!input.enabled) return { action: "skip", reason: "disabled" };
  if (input.force) return { action: "search", reason: "forced" };
  if (isConversational(input.query)) return { action: "skip", reason: "conversational" };
  if (input.hits.length === 0) return { action: "search", reason: "no-memory" };

  const allFresh = input.hits.every((hit) => hit.fresh);
  if (!allFresh) return { action: "search", reason: "stale-memory" };

  // The user told us an answer built on this entry was wrong. Verify it again.
  const trusted = input.hits.filter((hit) => isTrusted(hit.confidence ?? 1));
  if (trusted.length === 0) return { action: "search", reason: "low-confidence" };

  const best = Math.max(...trusted.map((hit) => hit.score));
  const threshold = input.minCoverage ?? 0.62;
  if (best >= threshold) return { action: "skip", reason: "high-coverage" };
  return { action: "search", reason: "no-memory" };
}

export function groundingReasonText(reason: GroundingDecision["reason"]): string {
  switch (reason) {
    case "fresh-memory":
      return "using fresh memory";
    case "high-coverage":
      return "fresh memory covers this";
    case "stale-memory":
      return "memory is older than its TTL, verifying on the web";
    case "low-confidence":
      return "memory was rated unreliable, verifying on the web";
    case "no-memory":
      return "nothing relevant in memory, searching the web";
    case "conversational":
      return "conversational turn, no search needed";
    case "disabled":
      return "grounding is disabled";
    case "forced":
      return "search forced by user";
  }
}
