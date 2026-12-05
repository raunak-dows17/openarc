import { randomUUID } from "node:crypto";
import type { CreatorProfile, Memory } from "../../../domain/entities";
import { PolicyError } from "../../../domain/errors";
import type { MemoryStore } from "../../../domain/ports/memory";
import type { Clock, CreatorProfileStore } from "../../../domain/ports/platform";

export interface CreatorProfileInput {
  name: string;
  niche?: string;
  audience?: string;
  platforms?: string[];
  formats?: string[];
  durationPolicy?: string;
  language?: string;
  scriptStyle?: string;
  tone?: string;
  visualStyle?: string;
  competitors?: string[];
  editor?: string;
  notes?: string;
}

export type CreatorProfilePatch = Partial<Omit<CreatorProfileInput, "name">> & {
  name?: string;
};

export interface CreatorProfileOverview {
  active?: CreatorProfile;
  profiles: CreatorProfile[];
}

export interface CreatorProfileDeps {
  profiles: CreatorProfileStore;
  memory: MemoryStore;
  clock: Clock;
}

const MAX_TEXT = 2000;
const DEFAULT_PLATFORMS = ["YouTube Shorts", "Instagram Reels", "YouTube long-form"];
const DEFAULT_FORMATS = ["shorts", "long-form"];

function text(value: string | undefined, fallback = ""): string {
  const clean = (value ?? "").replace(/\s+/g, " ").trim();
  if (clean.length > MAX_TEXT) {
    throw new PolicyError(`Creator profile fields are limited to ${MAX_TEXT} characters.`);
  }
  return clean || fallback;
}

function list(values: string[] | undefined, fallback: string[] = []): string[] {
  if (!values) return fallback;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const clean = value.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function summary(profile: CreatorProfile): string {
  return [
    `Creator profile "${profile.name}".`,
    `Niche: ${profile.niche || "not set"}.`,
    `Audience: ${profile.audience || "not set"}.`,
    `Platforms: ${profile.platforms.join(", ") || "not set"}.`,
    `Formats: ${profile.formats.join(", ") || "not set"}.`,
    `Duration: ${profile.durationPolicy || "not set"}.`,
    `Language: ${profile.language || "not set"}; script style: ${profile.scriptStyle || "not set"}.`,
    `Tone: ${profile.tone || "not set"}; visual style: ${profile.visualStyle || "not set"}.`,
    `Editor: ${profile.editor || "not set"}.`,
    `Competitors: ${profile.competitors.join(", ") || "not set"}.`,
    profile.notes ? `Notes: ${profile.notes}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Creates and edits the profile the Studio uses for research, scripts, and edit guidance. */
export class ManageCreatorProfiles {
  constructor(private readonly deps: CreatorProfileDeps) {}

  async list(): Promise<CreatorProfile[]> {
    return this.deps.profiles.list();
  }

  async overview(): Promise<CreatorProfileOverview> {
    return {
      ...(await this.deps.profiles.active().then((active) => (active ? { active } : {}))),
      profiles: await this.deps.profiles.list(),
    };
  }

  async create(input: CreatorProfileInput): Promise<CreatorProfile> {
    const name = text(input.name);
    if (!name) {
      throw new PolicyError(
        "The creator profile needs a name.",
        "Use /studio setup and give it a short name, such as \"Science shorts\".",
      );
    }
    const existing = await this.deps.profiles.list();
    if (existing.some((profile) => profile.name.toLowerCase() === name.toLowerCase())) {
      throw new PolicyError(
        `A creator profile named "${name}" already exists.`,
        "Use /studio list and /studio use <name>, or choose another name.",
      );
    }

    const now = this.deps.clock.now();
    const profile: CreatorProfile = {
      id: randomUUID(),
      name,
      niche: text(input.niche),
      audience: text(input.audience),
      platforms: list(input.platforms, DEFAULT_PLATFORMS),
      formats: list(input.formats, DEFAULT_FORMATS),
      durationPolicy: text(input.durationPolicy, "varies by topic"),
      language: text(input.language, "Hinglish"),
      scriptStyle: text(input.scriptStyle, "Roman Hinglish"),
      tone: text(input.tone, "clear, curious, fast"),
      visualStyle: text(input.visualStyle, "cinematic diagrams, clean typography"),
      competitors: list(input.competitors),
      editor: text(input.editor, "Canva"),
      notes: text(input.notes),
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.profiles.save(profile);
    await this.remember(profile, now);
    return profile;
  }

  async update(idOrName: string, patch: CreatorProfilePatch): Promise<CreatorProfile> {
    const current = await this.require(idOrName);
    const next: CreatorProfile = {
      ...current,
      ...(patch.name !== undefined ? { name: text(patch.name) } : {}),
      ...(patch.niche !== undefined ? { niche: text(patch.niche) } : {}),
      ...(patch.audience !== undefined ? { audience: text(patch.audience) } : {}),
      ...(patch.platforms !== undefined ? { platforms: list(patch.platforms) } : {}),
      ...(patch.formats !== undefined ? { formats: list(patch.formats) } : {}),
      ...(patch.durationPolicy !== undefined
        ? { durationPolicy: text(patch.durationPolicy, "varies by topic") }
        : {}),
      ...(patch.language !== undefined ? { language: text(patch.language) } : {}),
      ...(patch.scriptStyle !== undefined ? { scriptStyle: text(patch.scriptStyle) } : {}),
      ...(patch.tone !== undefined ? { tone: text(patch.tone) } : {}),
      ...(patch.visualStyle !== undefined ? { visualStyle: text(patch.visualStyle) } : {}),
      ...(patch.competitors !== undefined ? { competitors: list(patch.competitors) } : {}),
      ...(patch.editor !== undefined ? { editor: text(patch.editor) } : {}),
      ...(patch.notes !== undefined ? { notes: text(patch.notes) } : {}),
      updatedAt: this.deps.clock.now(),
    };
    if (!next.name) throw new PolicyError("The creator profile name cannot be empty.");

    const clash = (await this.deps.profiles.list()).find(
      (profile) =>
        profile.id !== current.id && profile.name.toLowerCase() === next.name.toLowerCase(),
    );
    if (clash) {
      throw new PolicyError(
        `A creator profile named "${next.name}" already exists.`,
        "Choose another name.",
      );
    }

    await this.deps.profiles.save(next);
    await this.remember(next, next.updatedAt);
    return next;
  }

  async use(idOrName: string): Promise<CreatorProfile> {
    const profile = await this.require(idOrName);
    await this.deps.profiles.setActive(profile.id, this.deps.clock.now());
    return profile;
  }

  async remove(idOrName: string): Promise<CreatorProfile> {
    const profile = await this.require(idOrName);
    await this.deps.profiles.delete(profile.id);
    await this.deps.memory.delete(`studio-profile-${profile.id}`).catch(() => undefined);
    return profile;
  }

  async active(): Promise<CreatorProfile | undefined> {
    return this.deps.profiles.active();
  }

  private async require(idOrName: string): Promise<CreatorProfile> {
    const reference = idOrName.trim();
    if (!reference) {
      throw new PolicyError(
        "Name a creator profile.",
        "Use /studio list to see what exists, or /studio setup to create one.",
      );
    }
    const profiles = await this.deps.profiles.list();
    const profile =
      profiles.find((entry) => entry.id === reference) ??
      profiles.find((entry) => entry.name.toLowerCase() === reference.toLowerCase());
    if (!profile) {
      throw new PolicyError(
        `No creator profile named "${reference}".`,
        profiles.length > 0
          ? `Available: ${profiles.map((entry) => entry.name).join(", ")}.`
          : "Create one with /studio setup.",
      );
    }
    return profile;
  }

  private async remember(profile: CreatorProfile, at: Date): Promise<void> {
    const memory: Memory = {
      id: `studio-profile-${profile.id}`,
      kind: "preference",
      content: summary(profile),
      importance: 0.8,
      confidence: 0.9,
      createdAt: at,
      useCount: 0,
    };
    await this.deps.memory.save(memory).catch(() => undefined);
  }
}
