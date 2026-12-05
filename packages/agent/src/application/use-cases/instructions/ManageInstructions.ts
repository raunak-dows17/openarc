import { randomUUID } from "node:crypto";
import type { InstructionScope, InstructionSet } from "../../../domain/entities";
import { PolicyError } from "../../../domain/errors";
import type { Clock, InstructionStore } from "../../../domain/ports/platform";

export interface InstructionInput {
  scope: InstructionScope;
  name: string;
  content: string;
  priority?: number;
  sessionId?: string;
}

export interface InstructionDeps {
  instructions: InstructionStore;
  clock: Clock;
}

const MAX_NAME = 80;
const MAX_CONTENT = 8000;
const SCOPES: InstructionScope[] = ["global", "agent", "session"];

function cleanName(value: string): string {
  const name = value.replace(/\s+/g, " ").trim();
  if (!name) throw new PolicyError("An instruction needs a name.");
  if (name.length > MAX_NAME) {
    throw new PolicyError(`Instruction names are limited to ${MAX_NAME} characters.`);
  }
  return name;
}

function cleanContent(value: string): string {
  const content = value.trim();
  if (!content) {
    throw new PolicyError("An instruction needs content.");
  }
  if (content.length > MAX_CONTENT) {
    throw new PolicyError(`Instructions are limited to ${MAX_CONTENT} characters.`);
  }
  return content;
}

/** CRUD for instruction sets. Session instructions are tied to one session. */
export class ManageInstructions {
  constructor(private readonly deps: InstructionDeps) {}

  async list(options?: {
    scope?: InstructionScope;
    sessionId?: string;
  }): Promise<InstructionSet[]> {
    return this.deps.instructions.list(options);
  }

  async add(input: InstructionInput): Promise<InstructionSet> {
    if (!SCOPES.includes(input.scope)) {
      throw new PolicyError(
        `Unknown instruction scope "${input.scope}".`,
        "Use global, agent, or session.",
      );
    }
    if (input.scope === "session" && !input.sessionId) {
      throw new PolicyError(
        "Session instructions need a session.",
        "Start a chat first, then add the instruction again.",
      );
    }

    const name = cleanName(input.name);
    const sessionId = input.scope === "session" ? input.sessionId : undefined;
    const existing = await this.deps.instructions.list({
      scope: input.scope,
      ...(sessionId ? { sessionId } : {}),
    });
    if (existing.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) {
      throw new PolicyError(
        `An instruction named "${name}" already exists in the ${input.scope} scope.`,
        "Edit the existing one, or use a different name.",
      );
    }

    const now = this.deps.clock.now();
    const instruction: InstructionSet = {
      id: randomUUID(),
      scope: input.scope,
      name,
      content: cleanContent(input.content),
      priority: clampPriority(input.priority ?? 0),
      enabled: true,
      ...(sessionId ? { sessionId } : {}),
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.instructions.save(instruction);
    return instruction;
  }

  async setEnabled(reference: string, enabled: boolean): Promise<InstructionSet> {
    const instruction = await this.require(reference);
    if (instruction.enabled === enabled) return instruction;
    const now = this.deps.clock.now();
    await this.deps.instructions.setEnabled(instruction.id, enabled, now);
    return { ...instruction, enabled, updatedAt: now };
  }

  async remove(reference: string): Promise<InstructionSet> {
    const instruction = await this.require(reference);
    await this.deps.instructions.delete(instruction.id);
    return instruction;
  }

  private async require(reference: string): Promise<InstructionSet> {
    const value = reference.trim();
    if (!value) {
      throw new PolicyError(
        "Name an instruction.",
        "Use /instructions to list them, then /instruction off <name>.",
      );
    }

    const all = await this.deps.instructions.list();
    const byId = all.find((entry) => entry.id === value);
    if (byId) return byId;

    const byName = all.filter((entry) => entry.name.toLowerCase() === value.toLowerCase());
    if (byName.length === 1 && byName[0]) return byName[0];
    if (byName.length > 1) {
      throw new PolicyError(
        `"${value}" is ambiguous across scopes.`,
        `Use the full id: ${byName.map((entry) => entry.id).join(", ")}.`,
      );
    }

    throw new PolicyError(
      `No instruction named "${value}".`,
      all.length > 0
        ? `Available: ${all.map((entry) => entry.name).join(", ")}.`
        : "Add one with /instruction add global <name> :: <content>.",
    );
  }
}

function clampPriority(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(-100, Math.round(value)));
}
