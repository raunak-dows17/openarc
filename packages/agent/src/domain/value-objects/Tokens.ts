/** Cheap, dependency-free estimate. Calibrated against Ollama's prompt_eval_count. */
export const CHARS_PER_TOKEN = 3.6;

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export interface BudgetShares {
  system: number;
  memory: number;
  evidence: number;
  history: number;
}

export const DEFAULT_SHARES: BudgetShares = {
  system: 0.16,
  memory: 0.16,
  evidence: 0.26,
  history: 0.34,
};

export class TokenBudget {
  readonly inputBudget: number;

  constructor(
    readonly numCtx: number,
    readonly outputReserve = 900,
  ) {
    this.inputBudget = Math.max(1024, numCtx - outputReserve);
  }

  share(name: keyof BudgetShares, shares: BudgetShares = DEFAULT_SHARES): number {
    return Math.floor(this.inputBudget * shares[name]);
  }
}
