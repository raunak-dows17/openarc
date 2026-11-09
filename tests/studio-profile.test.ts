import { describe, expect, it } from "vitest";
import { Database } from "../src/adapters/persistence/sqlite/Database";
import { SqliteCreatorProfileStore } from "../src/adapters/persistence/sqlite/SqliteCreatorProfileStore";
import { SqliteMemoryStore } from "../src/adapters/persistence/sqlite/SqliteMemoryStore";
import { ManageCreatorProfiles } from "../src/application/use-cases/studio/ManageCreatorProfiles";

function setup() {
  const db = new Database(":memory:");
  const profiles = new SqliteCreatorProfileStore(db);
  const memory = new SqliteMemoryStore(db);
  const clock = { now: () => new Date("2026-01-02T03:04:05.000Z") };
  return {
    db,
    profiles,
    memory,
    studio: new ManageCreatorProfiles({ profiles, memory, clock }),
  };
}

describe("creator profiles", () => {
  it("creates a profile, activates it, and remembers a concise summary", async () => {
    const { db, studio, memory } = setup();

    const profile = await studio.create({
      name: "Science shorts",
      niche: "educational science explainers",
      audience: "curious adults",
      platforms: ["YouTube Shorts", "Instagram Reels"],
      language: "Hinglish",
      competitors: ["Veritasium", "Kurzgesagt"],
      editor: "Canva",
    });

    expect(profile.name).toBe("Science shorts");
    expect(profile.formats).toEqual(["shorts", "long-form"]);
    expect((await studio.active())?.id).toBe(profile.id);

    const remembered = await memory.searchByText("Science shorts", 5);
    expect(remembered.some((entry) => entry.id === `studio-profile-${profile.id}`)).toBe(true);
    db.close();
  });

  it("updates fields and switches the active profile", async () => {
    const { db, studio } = setup();
    const first = await studio.create({ name: "First", niche: "first niche" });
    const second = await studio.create({ name: "Second", niche: "second niche" });

    expect((await studio.active())?.id).toBe(first.id);
    await studio.use("Second");
    expect((await studio.active())?.id).toBe(second.id);

    const updated = await studio.update("Second", {
      niche: "updated niche",
      platforms: ["YouTube Shorts"],
    });
    expect(updated.niche).toBe("updated niche");
    expect(updated.platforms).toEqual(["YouTube Shorts"]);

    const overview = await studio.overview();
    expect(overview.profiles).toHaveLength(2);
    expect(overview.active?.name).toBe("Second");
    db.close();
  });

  it("rejects duplicate names and unknown profiles", async () => {
    const { db, studio } = setup();
    await studio.create({ name: "Science" });

    await expect(studio.create({ name: "science" })).rejects.toThrow(/already exists/i);
    await expect(studio.use("missing")).rejects.toThrow(/no creator profile/i);
    await expect(studio.update("Science", { name: "" })).rejects.toThrow(/cannot be empty/i);
    db.close();
  });

  it("promotes another profile after the active one is removed", async () => {
    const { db, studio, memory } = setup();
    const first = await studio.create({ name: "First" });
    const second = await studio.create({ name: "Second" });

    await studio.remove(first.id);
    expect((await studio.active())?.id).toBe(second.id);
    expect(await studio.list()).toHaveLength(1);
    expect(await memory.searchByText("First", 5)).toEqual([]);
    db.close();
  });
});
