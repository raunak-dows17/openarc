import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/cli/args";

describe("cli arguments", () => {
  it("keeps the text after a command that takes a sentence", () => {
    // This broke once: the second positional overwrote the command, so
    // `openarc redact "some text"` reported `Unknown command "some text"`.
    const parsed = parseArgs(["redact", "email me at a@b.com", "today"]);
    expect(parsed.command).toBe("redact");
    expect(parsed.positional).toEqual(["email me at a@b.com", "today"]);
  });

  it("keeps subcommands", () => {
    expect(parseArgs(["cache", "stats"]).command).toBe("cache");
    expect(parseArgs(["cache", "stats"]).positional).toEqual(["stats"]);
    expect(parseArgs(["cache", "clear"]).positional).toEqual(["clear"]);
  });

  it("reads flags without treating their values as commands", () => {
    const parsed = parseArgs(["status", "--since", "24h", "--project", "demo"]);
    expect(parsed.command).toBe("status");
    expect(parsed.positional).toEqual([]);
    expect(parsed.flags.since).toBe("24h");
    expect(parsed.flags.project).toBe("demo");
  });

  it("parses the bench flags", () => {
    const parsed = parseArgs([
      "bench",
      "--model",
      "qwen3:8b",
      "--max-tokens",
      "256",
      "--reasoning-effort",
      "none",
      "--limit",
      "4",
      "--write",
    ]);
    expect(parsed.command).toBe("bench");
    expect(parsed.flags.model).toBe("qwen3:8b");
    expect(parsed.flags.maxTokens).toBe(256);
    expect(parsed.flags.reasoningEffort).toBe("none");
    expect(parsed.flags.limit).toBe(4);
    expect(parsed.flags.write).toBe(true);
  });

  it("does not swallow the next flag when a boolean flag is last", () => {
    const parsed = parseArgs(["bench", "--write", "--json"]);
    expect(parsed.flags.write).toBe(true);
    expect(parsed.flags.json).toBe(true);
    expect(parsed.positional).toEqual([]);
  });

  it("defaults to help", () => {
    expect(parseArgs([]).command).toBe("help");
  });
});
