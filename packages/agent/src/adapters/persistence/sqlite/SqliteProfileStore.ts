import { randomUUID } from "node:crypto";
import type { AgentProfile, Persona, ProfileState } from "../../../domain/entities";
import { StorageError } from "../../../domain/errors";
import type { ProfileStore } from "../../../domain/ports/platform";
import type { Database } from "./Database";

interface ProfileRow {
  agent_name: string;
  user_name: string;
  active_persona_id: string | null;
}

interface PersonaRow {
  id: string;
  name: string;
  prompt: string;
  created_at: string;
  updated_at: string;
}

function toPersona(row: PersonaRow): Persona {
  return {
    id: row.id,
    name: row.name,
    prompt: row.prompt,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

const DEFAULT_PERSONA_NAME = "Default";

export class SqliteProfileStore implements ProfileStore {
  constructor(private readonly db: Database) {}

  async ensure(seed: AgentProfile, at: Date): Promise<ProfileState> {
    const row = this.db.raw.prepare("SELECT * FROM profile WHERE id = 1").get() as
      | ProfileRow
      | undefined;

    if (!row) {
      const persona: Persona = {
        id: randomUUID(),
        name: DEFAULT_PERSONA_NAME,
        prompt: seed.persona,
        createdAt: at,
        updatedAt: at,
      };
      this.insertPersona(persona);
      this.db.raw
        .prepare(
          "INSERT INTO profile(id, agent_name, user_name, active_persona_id, updated_at) VALUES (1, ?, ?, ?, ?)",
        )
        .run(seed.agentName, seed.userName, persona.id, at.toISOString());
      return {
        profile: { agentName: seed.agentName, userName: seed.userName, persona: persona.prompt },
        activePersonaId: persona.id,
      };
    }

    let persona = row.active_persona_id
      ? (this.db.raw.prepare("SELECT * FROM personas WHERE id = ?").get(row.active_persona_id) as
          | PersonaRow
          | undefined)
      : undefined;

    // Self-heal a dangling active persona: recreate the configured default.
    if (!persona) {
      const healed: Persona = {
        id: randomUUID(),
        name: DEFAULT_PERSONA_NAME,
        prompt: seed.persona,
        createdAt: at,
        updatedAt: at,
      };
      this.insertPersona(healed);
      persona = {
        id: healed.id,
        name: healed.name,
        prompt: healed.prompt,
        created_at: healed.createdAt.toISOString(),
        updated_at: healed.updatedAt.toISOString(),
      };
      this.db.raw
        .prepare("UPDATE profile SET active_persona_id = ?, updated_at = ? WHERE id = 1")
        .run(healed.id, at.toISOString());
    }

    return {
      profile: {
        agentName: row.agent_name,
        userName: row.user_name,
        persona: persona.prompt,
      },
      activePersonaId: persona.id,
    };
  }

  async get(): Promise<ProfileState | undefined> {
    const row = this.db.raw.prepare("SELECT * FROM profile WHERE id = 1").get() as
      | ProfileRow
      | undefined;
    if (!row) return undefined;

    const persona = row.active_persona_id
      ? (this.db.raw.prepare("SELECT * FROM personas WHERE id = ?").get(row.active_persona_id) as
          | PersonaRow
          | undefined)
      : undefined;
    if (!persona) {
      throw new StorageError(
        "The active persona is missing from the database.",
        "Start openarc once to repair the profile, or add a persona with /persona add.",
      );
    }

    return {
      profile: {
        agentName: row.agent_name,
        userName: row.user_name,
        persona: persona.prompt,
      },
      activePersonaId: persona.id,
    };
  }

  async save(profile: AgentProfile, at: Date): Promise<void> {
    const result = this.db.raw
      .prepare("UPDATE profile SET agent_name = ?, user_name = ?, updated_at = ? WHERE id = 1")
      .run(profile.agentName, profile.userName, at.toISOString());
    if (Number(result.changes) === 0) {
      throw new StorageError("The profile row is missing.", "Restart openarc to seed it.");
    }
  }

  async listPersonas(): Promise<Persona[]> {
    const rows = this.db.raw
      .prepare("SELECT * FROM personas ORDER BY name COLLATE NOCASE")
      .all() as unknown as PersonaRow[];
    return rows.map(toPersona);
  }

  async persona(idOrName: string): Promise<Persona | undefined> {
    const row = this.db.raw
      .prepare("SELECT * FROM personas WHERE id = ? OR name = ? COLLATE NOCASE LIMIT 1")
      .get(idOrName, idOrName) as PersonaRow | undefined;
    return row ? toPersona(row) : undefined;
  }

  async savePersona(persona: Persona): Promise<void> {
    try {
      this.db.raw
        .prepare(
          `INSERT INTO personas(id, name, prompt, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             prompt = excluded.prompt,
             updated_at = excluded.updated_at`,
        )
        .run(
          persona.id,
          persona.name,
          persona.prompt,
          persona.createdAt.toISOString(),
          persona.updatedAt.toISOString(),
        );
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed: personas.name")) {
        throw new StorageError(
          `A persona named "${persona.name}" already exists.`,
          "Pick a different name or edit the existing persona.",
          { cause: error },
        );
      }
      throw error;
    }
  }

  async deletePersona(id: string): Promise<void> {
    this.db.raw.prepare("DELETE FROM personas WHERE id = ?").run(id);
  }

  async setActivePersona(personaId: string, at: Date): Promise<void> {
    const result = this.db.raw
      .prepare("UPDATE profile SET active_persona_id = ?, updated_at = ? WHERE id = 1")
      .run(personaId, at.toISOString());
    if (Number(result.changes) === 0) {
      throw new StorageError("The profile row is missing.", "Restart openarc to seed it.");
    }
  }

  private insertPersona(persona: Persona): void {
    this.db.raw
      .prepare(
        "INSERT INTO personas(id, name, prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        persona.id,
        persona.name,
        persona.prompt,
        persona.createdAt.toISOString(),
        persona.updatedAt.toISOString(),
      );
  }
}
