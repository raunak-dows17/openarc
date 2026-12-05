import type { AuthoringOutcome } from "./AuthorCapability";
import type { AuthorCapability } from "./AuthorCapability";
import type { AuthoringStore, Clock } from "../../../domain/ports/platform";
import { toMessage } from "../../../domain/errors";

export interface IdleAuthorOptions {
  enabled: boolean;
  idleMinutes: number;
  intervalHours: number;
}

export interface IdleAuthorDeps {
  author: AuthorCapability;
  store: Pick<AuthoringStore, "lastAuthoringRun" | "markAuthoringRun">;
  clock: Clock;
  options: IdleAuthorOptions;
  log: (line: string) => void;
}

/**
 * Runs at most one authoring pass per interval, and only after the scheduler
 * has been idle for a while. It records the attempt before calling the model so
 * a crash or a bad response cannot cause a retry loop.
 */
export class IdleAuthor {
  constructor(private readonly deps: IdleAuthorDeps) {}

  async maybeRun(
    now: Date,
    lastActivity: Date,
    signal?: AbortSignal,
  ): Promise<AuthoringOutcome | undefined> {
    if (!this.deps.options.enabled || signal?.aborted) return undefined;

    const idleMs = this.deps.options.idleMinutes * 60_000;
    if (now.getTime() - lastActivity.getTime() < idleMs) return undefined;

    const last = await this.deps.store.lastAuthoringRun();
    const intervalMs = this.deps.options.intervalHours * 3_600_000;
    if (last && now.getTime() - last.getTime() < intervalMs) return undefined;

    await this.deps.store.markAuthoringRun(now);
    try {
      const outcome = await this.deps.author.propose(signal);
      if (outcome.kind === "skipped") {
        this.deps.log(`authoring skipped: ${outcome.reason}`);
      } else {
        this.deps.log(
          `drafted ${outcome.kind} "${outcome.name}" · approve with \`openarc ${outcome.kind}s approve ${outcome.name}\``,
        );
      }
      return outcome;
    } catch (error) {
      this.deps.log(`authoring failed: ${toMessage(error)}`);
      return undefined;
    }
  }
}
