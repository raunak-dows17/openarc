import { BudgetExceededError } from "../domain/errors";
import type { Clock, Ledger } from "../domain/ports";

export interface BudgetOptions {
  /** Daily cap in tokens for every project. Zero disables the guard. */
  dailyTokenCap: number;
  /** Optional tighter caps for named projects. */
  projectCaps?: Record<string, number>;
}

/**
 * A hard daily token ceiling per project. Local inference costs no money, but a
 * runaway agent still burns your machine, so the guard is denominated in tokens.
 * It fails closed: a ledger read error blocks the request rather than allowing it.
 */
export class BudgetGuard {
  constructor(
    private readonly deps: { ledger: Ledger; clock: Clock; options: BudgetOptions },
  ) {}

  capFor(project: string): number {
    return this.deps.options.projectCaps?.[project] ?? this.deps.options.dailyTokenCap;
  }

  async used(project: string): Promise<number> {
    return this.deps.ledger.tokensSince(project, this.startOfDay());
  }

  async check(project: string): Promise<void> {
    const cap = this.capFor(project);
    if (cap <= 0) return;
    const used = await this.used(project);
    if (used < cap) return;
    throw new BudgetExceededError(
      `Project "${project}" used its daily budget of ${cap.toLocaleString()} tokens.`,
      `Used ${used.toLocaleString()} tokens today. Raise the cap or wait for the next day.`,
    );
  }

  private startOfDay(): Date {
    const now = this.deps.clock.now();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }
}
