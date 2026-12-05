import { randomUUID } from "node:crypto";
import type { AgentProfile, Persona } from "../../../domain/entities";
import { PolicyError } from "../../../domain/errors";
import type { Clock, ProfileStore } from "../../../domain/ports/platform";

export interface ProfileOverview {
  profile: AgentProfile;
  activePersona: Persona;
  personas: Persona[];
}

export interface ProfileDeps {
  profiles: ProfileStore;
  clock: Clock;
  /** Pushes the new identity into the live agent. */
  apply(profile: AgentProfile): void;
}

const MAX_NAME = 60;
const MAX_PROMPT = 4000;

function cleanName(value: string): string {
  const name = value.replace(/\s+/g, " ").trim();
  if (!name) throw new PolicyError("A name cannot be empty.");
  if (name.length > MAX_NAME) {
    throw new PolicyError(`Names are limited to ${MAX_NAME} characters.`);
  }
  return name;
}

function cleanPrompt(value: string): string {
  const prompt = value.trim();
  if (!prompt) {
    throw new PolicyError(
      "A persona prompt cannot be empty.",
      "Describe how the agent should behave, for example: \"a terse engineer who cites sources\".",
    );
  }
  if (prompt.length > MAX_PROMPT) {
    throw new PolicyError(`Persona prompts are limited to ${MAX_PROMPT} characters.`);
  }
  return prompt;
}

/** Edits the agent's identity and manages named personas. */
export class ManageProfile {
  constructor(private readonly deps: ProfileDeps) {}

  async overview(): Promise<ProfileOverview> {
    const state = await this.current();
    const personas = await this.deps.profiles.listPersonas();
    const activePersona = personas.find((persona) => persona.id === state.activePersonaId);
    if (!activePersona) {
      throw new PolicyError(
        "The active persona is missing.",
        "Restart openarc to repair the profile, or add one with /persona add.",
      );
    }
    return { profile: state.profile, activePersona, personas };
  }

  async setAgentName(name: string): Promise<AgentProfile> {
    const state = await this.current();
    const next = { ...state.profile, agentName: cleanName(name) };
    await this.deps.profiles.save(next, this.deps.clock.now());
    this.deps.apply(next);
    return next;
  }

  /** An empty value clears the user's name. */
  async setUserName(name: string): Promise<AgentProfile> {
    const state = await this.current();
    const trimmed = name.replace(/\s+/g, " ").trim();
    if (trimmed.length > MAX_NAME) {
      throw new PolicyError(`Names are limited to ${MAX_NAME} characters.`);
    }
    const next = { ...state.profile, userName: trimmed };
    await this.deps.profiles.save(next, this.deps.clock.now());
    this.deps.apply(next);
    return next;
  }

  async addPersona(input: { name: string; prompt: string; use?: boolean }): Promise<Persona> {
    const name = cleanName(input.name);
    const existing = await this.deps.profiles.persona(name);
    if (existing) {
      throw new PolicyError(
        `A persona named "${name}" already exists.`,
        `Edit it with /persona edit ${name} :: <prompt>, or choose another name.`,
      );
    }

    const now = this.deps.clock.now();
    const persona: Persona = {
      id: randomUUID(),
      name,
      prompt: cleanPrompt(input.prompt),
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.profiles.savePersona(persona);
    if (input.use) await this.activate(persona);
    return persona;
  }

  async usePersona(idOrName: string): Promise<Persona> {
    const persona = await this.requirePersona(idOrName);
    await this.activate(persona);
    return persona;
  }

  async editPersona(
    idOrName: string,
    input: { name?: string; prompt?: string },
  ): Promise<Persona> {
    const persona = await this.requirePersona(idOrName);
    const next: Persona = {
      ...persona,
      ...(input.name !== undefined ? { name: cleanName(input.name) } : {}),
      ...(input.prompt !== undefined ? { prompt: cleanPrompt(input.prompt) } : {}),
      updatedAt: this.deps.clock.now(),
    };

    if (next.name.toLowerCase() !== persona.name.toLowerCase()) {
      const clash = await this.deps.profiles.persona(next.name);
      if (clash && clash.id !== persona.id) {
        throw new PolicyError(
          `A persona named "${next.name}" already exists.`,
          "Pick a different name.",
        );
      }
    }

    await this.deps.profiles.savePersona(next);

    const state = await this.current();
    if (state.activePersonaId === persona.id) {
      this.deps.apply({ ...state.profile, persona: next.prompt });
    }
    return next;
  }

  async removePersona(idOrName: string): Promise<Persona> {
    const persona = await this.requirePersona(idOrName);
    const state = await this.current();
    if (state.activePersonaId === persona.id) {
      throw new PolicyError(
        `"${persona.name}" is the active persona.`,
        "Switch to another persona with /persona use <name> before removing it.",
      );
    }
    const all = await this.deps.profiles.listPersonas();
    if (all.length <= 1) {
      throw new PolicyError("The last persona cannot be removed.");
    }
    await this.deps.profiles.deletePersona(persona.id);
    return persona;
  }

  private async activate(persona: Persona): Promise<void> {
    const state = await this.current();
    await this.deps.profiles.setActivePersona(persona.id, this.deps.clock.now());
    this.deps.apply({ ...state.profile, persona: persona.prompt });
  }

  private async requirePersona(idOrName: string): Promise<Persona> {
    const reference = idOrName.trim();
    if (!reference) {
      throw new PolicyError(
        "Name a persona.",
        "Use /personas to list them, for example: /persona use Brief.",
      );
    }
    const persona = await this.deps.profiles.persona(reference);
    if (!persona) {
      const all = await this.deps.profiles.listPersonas();
      throw new PolicyError(
        `No persona named "${reference}".`,
        all.length > 0
          ? `Available: ${all.map((entry) => entry.name).join(", ")}.`
          : "Create one with /persona add <name> :: <prompt>.",
      );
    }
    return persona;
  }

  private async current() {
    const state = await this.deps.profiles.get();
    if (!state) {
      throw new PolicyError(
        "The profile has not been initialised.",
        "Start openarc once so it can seed from config.toml.",
      );
    }
    return state;
  }
}
