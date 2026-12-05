import { describe, expect, it } from "vitest";
import {
  commandDetail,
  commandHint,
  findCommand,
  groupedCommands,
  suggestCommands,
} from "../src/interface/cli/commands";

describe("TUI command registry", () => {
  it("finds commands by name, slash, and alias", () => {
    expect(findCommand("help")?.name).toBe("help");
    expect(findCommand("/job")?.name).toBe("job");
    expect(findCommand("quit")?.name).toBe("exit");
  });

  it("suggests commands from a slash prefix", () => {
    const results = suggestCommands("/mo");
    expect(results.map((command) => command.name)).toContain("model");
    expect(results.map((command) => command.name)).toContain("models");
  });

  it("does not suggest once arguments have started", () => {
    expect(suggestCommands("/job add")).toEqual([]);
    expect(suggestCommands("hello")).toEqual([]);
  });

  it("shows usage once a command has arguments", () => {
    expect(commandHint("/job ")).toContain("/job add");
    expect(commandHint("/job")).toBeUndefined();
    expect(commandHint("plain text")).toBeUndefined();
  });

  it("groups commands by category and filters them", () => {
    const groups = groupedCommands();
    expect(groups.length).toBeGreaterThan(3);
    expect(groups.flatMap((group) => group.commands).map((command) => command.name)).toContain(
      "model",
    );

    const filtered = groupedCommands("schedule");
    const names = filtered.flatMap((group) => group.commands).map((command) => command.name);
    expect(names).toContain("job");
  });

  it("renders a command detail with usage and examples", () => {
    const detail = commandDetail(findCommand("job")!);
    expect(detail).toContain("usage:");
    expect(detail).toContain("examples:");
    expect(detail).toContain("0 9 * * 1-5");
  });
});
