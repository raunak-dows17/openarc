import type { CreatorProfile } from "../../../domain/entities";
import type { CreatorProfileStore } from "../../../domain/ports/platform";
import type { Database } from "./Database";

interface CreatorProfileRow {
  id: string;
  name: string;
  niche: string;
  audience: string;
  platforms: string;
  formats: string;
  duration_policy: string;
  language: string;
  script_style: string;
  tone: string;
  visual_style: string;
  competitors: string;
  editor: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

function strings(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function toProfile(row: CreatorProfileRow): CreatorProfile {
  return {
    id: row.id,
    name: row.name,
    niche: row.niche,
    audience: row.audience,
    platforms: strings(row.platforms),
    formats: strings(row.formats),
    durationPolicy: row.duration_policy,
    language: row.language,
    scriptStyle: row.script_style,
    tone: row.tone,
    visualStyle: row.visual_style,
    competitors: strings(row.competitors),
    editor: row.editor,
    notes: row.notes,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export class SqliteCreatorProfileStore implements CreatorProfileStore {
  constructor(private readonly db: Database) {}

  async list(): Promise<CreatorProfile[]> {
    const rows = this.db.raw
      .prepare("SELECT * FROM creator_profiles ORDER BY updated_at DESC, name")
      .all() as unknown as CreatorProfileRow[];
    return rows.map(toProfile);
  }

  async active(): Promise<CreatorProfile | undefined> {
    const row = this.db.raw
      .prepare("SELECT * FROM creator_profiles WHERE active = 1 ORDER BY updated_at DESC LIMIT 1")
      .get() as CreatorProfileRow | undefined;
    return row ? toProfile(row) : undefined;
  }

  async save(profile: CreatorProfile): Promise<void> {
    const existing = this.db.raw
      .prepare("SELECT id FROM creator_profiles WHERE id = ?")
      .get(profile.id) as { id: string } | undefined;

    if (existing) {
      this.db.raw
        .prepare(
          `UPDATE creator_profiles SET
             name = ?, niche = ?, audience = ?, platforms = ?, formats = ?,
             duration_policy = ?, language = ?, script_style = ?, tone = ?,
             visual_style = ?, competitors = ?, editor = ?, notes = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          profile.name,
          profile.niche,
          profile.audience,
          JSON.stringify(profile.platforms),
          JSON.stringify(profile.formats),
          profile.durationPolicy,
          profile.language,
          profile.scriptStyle,
          profile.tone,
          profile.visualStyle,
          JSON.stringify(profile.competitors),
          profile.editor,
          profile.notes,
          profile.updatedAt.toISOString(),
          profile.id,
        );
    } else {
      this.db.raw
        .prepare(
          `INSERT INTO creator_profiles
             (id, name, niche, audience, platforms, formats, duration_policy, language,
              script_style, tone, visual_style, competitors, editor, notes, active,
              created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(
          profile.id,
          profile.name,
          profile.niche,
          profile.audience,
          JSON.stringify(profile.platforms),
          JSON.stringify(profile.formats),
          profile.durationPolicy,
          profile.language,
          profile.scriptStyle,
          profile.tone,
          profile.visualStyle,
          JSON.stringify(profile.competitors),
          profile.editor,
          profile.notes,
          profile.createdAt.toISOString(),
          profile.updatedAt.toISOString(),
        );
    }

    if (!(await this.active())) {
      await this.setActive(profile.id, profile.updatedAt);
    }
  }

  async setActive(id: string, at: Date): Promise<void> {
    this.db.raw.prepare("UPDATE creator_profiles SET active = 0 WHERE active = 1").run();
    this.db.raw
      .prepare("UPDATE creator_profiles SET active = 1, updated_at = ? WHERE id = ?")
      .run(at.toISOString(), id);
    const row = this.db.raw
      .prepare("SELECT active FROM creator_profiles WHERE id = ?")
      .get(id) as { active: number } | undefined;
    if (!row || row.active !== 1) throw new Error(`No creator profile with id "${id}".`);
  }

  async delete(id: string): Promise<void> {
    const existing = this.db.raw
      .prepare("SELECT active FROM creator_profiles WHERE id = ?")
      .get(id) as { active: number } | undefined;
    if (!existing) throw new Error(`No creator profile with id "${id}".`);
    this.db.raw.prepare("DELETE FROM creator_profiles WHERE id = ?").run(id);
    if (existing.active === 1) {
      const next = this.db.raw
        .prepare("SELECT id FROM creator_profiles ORDER BY updated_at DESC LIMIT 1")
        .get() as { id: string } | undefined;
      if (next) {
        this.db.raw.prepare("UPDATE creator_profiles SET active = 1 WHERE id = ?").run(next.id);
      }
    }
  }
}
