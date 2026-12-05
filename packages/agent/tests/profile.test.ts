import { describe, expect, it } from "vitest";
import { ManageInstructions } from "../src/application/use-cases/instructions/ManageInstructions";
import { ManageProfile } from "../src/application/use-cases/profile/ManageProfile";
import type { AgentProfile } from "../src/domain/entities";
import { PolicyError } from "../src/domain/errors";
import { FakeInstructionStore, FakeProfileStore } from "./helpers/fakes";

const NOW = new Date("2026-11-02T09:00:00Z");
const clock = { now: () => NOW };

const seed: AgentProfile = {
  agentName: "Arc",
  userName: "",
  persona: "a calm, precise local agent.",
};

async function buildProfile() {
  const store = new FakeProfileStore();
  await store.ensure(seed, NOW);
  const applied: AgentProfile[] = [];
  const manager = new ManageProfile({
    profiles: store,
    clock,
    apply: (profile) => applied.push(profile),
  });
  return { store, manager, applied };
}

async function buildInstructions() {
  const store = new FakeInstructionStore();
  const manager = new ManageInstructions({ instructions: store, clock });
  return { store, manager };
}

describe("profile management", () => {
  it("seeds an identity and a default persona", async () => {
    const { manager } = await buildProfile();

    const overview = await manager.overview();

    expect(overview.profile.agentName).toBe("Arc");
    expect(overview.activePersona.name).toBe("Default");
    expect(overview.activePersona.prompt).toBe(seed.persona);
    expect(overview.personas).toHaveLength(1);
  });

  it("renames the agent and stores the user's name", async () => {
    const { manager, store, applied } = await buildProfile();

    await manager.setAgentName("  Nova  ");
    await manager.setUserName("  Raunak ");

    expect(applied[0]?.agentName).toBe("Nova");
    expect(applied[1]?.userName).toBe("Raunak");
    expect((await store.get())?.profile).toMatchObject({
      agentName: "Nova",
      userName: "Raunak",
    });
  });

  it("clears the user's name with an empty value", async () => {
    const { manager, store } = await buildProfile();
    await manager.setUserName("Raunak");

    await manager.setUserName("");

    expect((await store.get())?.profile.userName).toBe("");
  });

  it("adds a persona, switches to it, and applies its prompt", async () => {
    const { manager, store, applied } = await buildProfile();

    const persona = await manager.addPersona({
      name: "Brief",
      prompt: "answer in one sentence",
      use: true,
    });

    expect(persona.name).toBe("Brief");
    expect((await store.get())?.activePersonaId).toBe(persona.id);
    expect(applied.at(-1)?.persona).toBe("answer in one sentence");
  });

  it("switches back to a named persona", async () => {
    const { manager, store } = await buildProfile();
    await manager.addPersona({ name: "Brief", prompt: "be brief", use: true });

    const persona = await manager.usePersona("default");

    expect(persona.name).toBe("Default");
    expect((await store.get())?.activePersonaId).toBe(persona.id);
  });

  it("edits the active persona in place", async () => {
    const { manager, applied } = await buildProfile();

    await manager.editPersona("Default", { prompt: "a skeptical reviewer" });

    expect(applied.at(-1)?.persona).toBe("a skeptical reviewer");
  });

  it("rejects duplicate persona names case-insensitively", async () => {
    const { manager } = await buildProfile();
    await manager.addPersona({ name: "Brief", prompt: "be brief" });

    await expect(manager.addPersona({ name: "brief", prompt: "again" })).rejects.toBeInstanceOf(
      PolicyError,
    );
  });

  it("refuses to remove the active persona", async () => {
    const { manager } = await buildProfile();

    await expect(manager.removePersona("Default")).rejects.toThrow(/active persona/i);
  });

  it("removes an inactive persona", async () => {
    const { manager, store } = await buildProfile();
    await manager.addPersona({ name: "Brief", prompt: "be brief" });

    await manager.removePersona("Brief");

    expect(await store.listPersonas()).toHaveLength(1);
  });

  it("explains an unknown persona with the available names", async () => {
    const { manager } = await buildProfile();

    await expect(manager.usePersona("Ghost")).rejects.toMatchObject({
      hint: expect.stringContaining("Available: Default"),
    });
  });
});

describe("instruction management", () => {
  it("adds instructions per scope and lists them by priority", async () => {
    const { manager } = await buildInstructions();

    await manager.add({ scope: "global", name: "Style", content: "Use metric units.", priority: 1 });
    await manager.add({ scope: "agent", name: "Tone", content: "Be terse.", priority: 5 });
    const session = await manager.add({
      scope: "session",
      name: "Task",
      content: "This session is about SQLite.",
      sessionId: "s1",
    });

    const all = await manager.list();
    expect(all.map((entry) => entry.name)).toEqual(["Tone", "Style", "Task"]);
    expect(session.sessionId).toBe("s1");
    expect(await manager.list({ scope: "agent" })).toHaveLength(1);
    expect(await manager.list({ scope: "session", sessionId: "s1" })).toHaveLength(1);
    expect(await manager.list({ scope: "session", sessionId: "s2" })).toHaveLength(0);
  });

  it("requires a session for session-scoped instructions", async () => {
    const { manager } = await buildInstructions();

    await expect(
      manager.add({ scope: "session", name: "Task", content: "no session" }),
    ).rejects.toThrow(/need a session/i);
  });

  it("rejects duplicate names within a scope but allows them across scopes", async () => {
    const { manager } = await buildInstructions();
    await manager.add({ scope: "global", name: "Style", content: "a" });

    await expect(
      manager.add({ scope: "global", name: "style", content: "b" }),
    ).rejects.toBeInstanceOf(PolicyError);
    await expect(
      manager.add({ scope: "agent", name: "Style", content: "c" }),
    ).resolves.toBeDefined();
  });

  it("toggles and removes instructions by name", async () => {
    const { manager } = await buildInstructions();
    const added = await manager.add({ scope: "global", name: "Style", content: "a" });

    expect((await manager.setEnabled("Style", false)).enabled).toBe(false);
    expect((await manager.list())[0]?.enabled).toBe(false);

    await manager.remove("style");
    expect(await manager.list()).toHaveLength(0);
    expect(added.id).toBeTruthy();
  });

  it("reports ambiguous names instead of guessing", async () => {
    const { manager } = await buildInstructions();
    await manager.add({ scope: "global", name: "Style", content: "a" });
    await manager.add({ scope: "agent", name: "style", content: "b" });

    await expect(manager.setEnabled("Style", false)).rejects.toThrow(/ambiguous/i);
  });

  it("explains an unknown reference", async () => {
    const { manager } = await buildInstructions();

    await expect(manager.remove("Ghost")).rejects.toMatchObject({
      hint: expect.stringContaining("Add one with"),
    });
  });

  it("clamps priority to a sane range", async () => {
    const { manager } = await buildInstructions();
    const low = await manager.add({ scope: "global", name: "Low", content: "a", priority: -500 });
    const high = await manager.add({ scope: "global", name: "High", content: "b", priority: 500 });

    expect(low.priority).toBe(-100);
    expect(high.priority).toBe(100);
  });
});
