import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/interface/cli/args";
import { ConfigError } from "../src/domain/errors";

describe("cli arguments", () => {
  it("treats bare words as a one-shot prompt", () => {
    const args = parseArgs(["what", "is", "new?"]);

    expect(args.command).toBe("chat");
    expect(args.prompt).toBe("what is new?");
  });

  it("accepts --print and chat flags in any order", () => {
    const args = parseArgs(["--rate", "good", "-m", "qwen3:8b", "-p", "hello", "-s", "s1"]);

    expect(args).toMatchObject({
      command: "chat",
      prompt: "hello",
      model: "qwen3:8b",
      session: "s1",
      rate: "good",
    });
  });

  it("parses doctor, help, and logo", () => {
    expect(parseArgs(["doctor"]).command).toBe("doctor");
    expect(parseArgs(["--help"]).command).toBe("help");
    expect(parseArgs(["--version"]).command).toBe("version");
    expect(parseArgs(["logo"]).command).toBe("logo");
    expect(parseArgs(["telegram"]).command).toBe("telegram");
    expect(parseArgs(["telegram", "--model", "qwen3:8b"])).toMatchObject({
      command: "telegram",
      model: "qwen3:8b",
    });
  });

  it("parses daemon start, detach, status, and stop", () => {
    expect(parseArgs(["daemon"])).toMatchObject({ command: "daemon" });
    expect(parseArgs(["daemon", "--detach", "--poll", "5"])).toMatchObject({
      command: "daemon",
      detach: true,
      pollMs: 5000,
    });
    expect(parseArgs(["daemon", "status"])).toMatchObject({
      command: "daemon",
      daemonAction: "status",
    });
    expect(parseArgs(["daemon", "stop"])).toMatchObject({
      command: "daemon",
      daemonAction: "stop",
    });
  });

  it("parses job commands", () => {
    expect(parseArgs(["jobs"])).toMatchObject({ command: "jobs" });
    expect(
      parseArgs([
        "job",
        "add",
        "Morning brief",
        "--cron",
        "0 9 * * 1-5",
        "--prompt",
        "Summarize the news.",
      ]),
    ).toMatchObject({
      command: "job",
      jobAction: "add",
      name: "Morning brief",
      cron: "0 9 * * 1-5",
      prompt: "Summarize the news.",
    });
    expect(parseArgs(["job", "on", "Morning brief"])).toMatchObject({
      command: "job",
      jobAction: "on",
      name: "Morning brief",
    });
  });

  it("parses capability commands", () => {
    expect(parseArgs(["skills"])).toMatchObject({ command: "skills" });
    expect(parseArgs(["tools"])).toMatchObject({ command: "tools" });
    expect(parseArgs(["author"])).toMatchObject({ command: "author" });
    expect(parseArgs(["skill", "approve", "deploy-checklist"])).toMatchObject({
      command: "skill",
      capabilityAction: "approve",
      name: "deploy-checklist",
    });
    expect(parseArgs(["tool", "off", "release_notes"])).toMatchObject({
      command: "tool",
      capabilityAction: "off",
      name: "release_notes",
    });
  });

  it("validates capability syntax", () => {
    expect(() => parseArgs(["skill"])).toThrow(/action/i);
    expect(() => parseArgs(["skill", "approve"])).toThrow(/name/i);
    expect(() => parseArgs(["tool", "bogus", "x"])).toThrow(/tool action/i);
  });

  it("validates job and daemon syntax", () => {
    expect(() => parseArgs(["job"])).toThrow(ConfigError);
    expect(() => parseArgs(["job", "add", "Morning"])).toThrow(/schedule/i);
    expect(() => parseArgs(["job", "add", "Morning", "--cron", "0 9 * * *"])).toThrow(/prompt/i);
    expect(() => parseArgs(["job", "on"])).toThrow(/name/i);
    expect(() => parseArgs(["daemon", "bogus"])).toThrow(/daemon action/i);
    expect(() => parseArgs(["--poll", "nope"])).toThrow(/positive/i);
    expect(() => parseArgs(["telegram", "--detach"])).toThrow(/foreground/i);
    expect(() => parseArgs(["--wat"])).toThrow(/Unknown flag/);
  });
});
