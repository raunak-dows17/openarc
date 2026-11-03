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

  it("parses doctor and help", () => {
    expect(parseArgs(["doctor"]).command).toBe("doctor");
    expect(parseArgs(["--help"]).command).toBe("help");
    expect(parseArgs(["--version"]).command).toBe("version");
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
