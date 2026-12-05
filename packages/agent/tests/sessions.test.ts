import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ManageSessions } from "../src/application/use-cases/sessions/ManageSessions";
import { PolicyError } from "../src/domain/errors";
import { FakeSessionStore } from "./helpers/fakes";

const NOW = new Date("2026-11-02T09:00:00Z");

function build() {
  const sessions = new FakeSessionStore(true);
  return { sessions, manager: new ManageSessions({ sessions, workspace: "" }) };
}

async function seed(sessions: FakeSessionStore, id: string, title: string) {
  await sessions.appendMessage(id, {
    id: `${id}-m1`,
    role: "user",
    content: title,
    createdAt: NOW,
  });
  await sessions.appendMessage(id, {
    id: `${id}-m2`,
    role: "assistant",
    content: `Re: ${title}`,
    createdAt: new Date(NOW.getTime() + 1000),
  });
}

describe("session management", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "openarc-sessions-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("lists sessions newest first and filters by title", async () => {
    const { sessions, manager } = build();
    await seed(sessions, "s1", "Indexing SQLite tables");
    await seed(sessions, "s2", "Release notes summary");

    const all = await manager.list();
    expect(all.map((session) => session.id)).toEqual(["s1", "s2"]);

    const filtered = await manager.list(10, "sqlite");
    expect(filtered.map((session) => session.id)).toEqual(["s1"]);

    const byId = await manager.list(10, "s2");
    expect(byId).toHaveLength(1);
  });

  it("returns the full message list and a short preview", async () => {
    const { sessions, manager } = build();
    await seed(sessions, "s1", "Only session");

    const messages = await manager.messages("s1");
    expect(messages.map((message) => message.content)).toEqual([
      "Only session",
      "Re: Only session",
    ]);

    expect(await manager.preview("s1", 1)).toHaveLength(1);
    expect((await manager.preview("s1", 1))[0]?.role).toBe("assistant");
  });

  it("renames with whitespace collapsing and validates the title", async () => {
    const { sessions, manager } = build();
    await seed(sessions, "s1", "Original");

    await manager.rename("s1", "  New    title  ");
    const [renamed] = await manager.list();
    expect(renamed?.title).toBe("New title");

    await expect(manager.rename("s1", "   ")).rejects.toThrow(PolicyError);
    await expect(manager.rename("s1", "x".repeat(121))).rejects.toThrow(/120/);
  });

  it("removes a session", async () => {
    const { sessions, manager } = build();
    await seed(sessions, "s1", "Original");

    await manager.remove("s1");
    expect(await manager.list()).toEqual([]);
    expect(await manager.messages("s1")).toEqual([]);
  });

  it("exports a session to markdown inside the workspace", async () => {
    const sessions = new FakeSessionStore(true);
    const manager = new ManageSessions({ sessions, workspace: dir });
    await seed(sessions, "s1", "Indexing SQLite tables");

    const path = await manager.export("s1");
    expect(path.startsWith(dir)).toBe(true);
    expect(path.endsWith(".md")).toBe(true);

    const markdown = readFileSync(path, "utf8");
    expect(markdown).toContain("# Indexing SQLite tables");
    expect(markdown).toContain("## You");
    expect(markdown).toContain("## Arc");
    expect(markdown).toContain("session: s1");
  });

  it("rejects exporting an unknown session", async () => {
    const sessions = new FakeSessionStore(true);
    const manager = new ManageSessions({ sessions, workspace: dir });

    await expect(manager.export("missing")).rejects.toThrow(/No session/);
  });
});
