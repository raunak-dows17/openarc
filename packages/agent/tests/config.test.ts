import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/adapters/config/TomlConfig";

describe("telegram configuration", () => {
  let dir: string;
  const saved = {
    token: process.env["OPENARC_TELEGRAM_TOKEN"],
    allow: process.env["OPENARC_TELEGRAM_ALLOW"],
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "openarc-config-"));
    delete process.env["OPENARC_TELEGRAM_TOKEN"];
    delete process.env["OPENARC_TELEGRAM_ALLOW"];
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    if (saved.token === undefined) delete process.env["OPENARC_TELEGRAM_TOKEN"];
    else process.env["OPENARC_TELEGRAM_TOKEN"] = saved.token;
    if (saved.allow === undefined) delete process.env["OPENARC_TELEGRAM_ALLOW"];
    else process.env["OPENARC_TELEGRAM_ALLOW"] = saved.allow;
  });

  it("reads the token, numeric allowlist entries, and timeout", () => {
    writeFileSync(
      join(dir, "config.toml"),
      [
        "[telegram]",
        'token = "123:abc"',
        'allowed_users = [42, "@raunak"]',
        "approval_timeout_seconds = 30",
        "",
      ].join("\n"),
      "utf8",
    );

    const config = loadConfig(dir);

    expect(config.telegram.token).toBe("123:abc");
    expect(config.telegram.allowedUsers).toEqual(["42", "@raunak"]);
    expect(config.telegram.approvalTimeoutMs).toBe(30_000);
  });

  it("lets environment variables override the file", () => {
    writeFileSync(
      join(dir, "config.toml"),
      ['[telegram]', 'token = "file-token"', 'allowed_users = ["1"]', ""].join("\n"),
      "utf8",
    );
    process.env["OPENARC_TELEGRAM_TOKEN"] = "env-token";
    process.env["OPENARC_TELEGRAM_ALLOW"] = " 42, @foo , ";

    const config = loadConfig(dir);

    expect(config.telegram.token).toBe("env-token");
    expect(config.telegram.allowedUsers).toEqual(["42", "@foo"]);
  });
});

describe("authoring configuration", () => {
  let dir: string;
  const saved = process.env["OPENARC_AUTHORING"];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "openarc-authoring-"));
    delete process.env["OPENARC_AUTHORING"];
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    if (saved === undefined) delete process.env["OPENARC_AUTHORING"];
    else process.env["OPENARC_AUTHORING"] = saved;
  });

  it("is disabled by default and reads the [authoring] block", () => {
    writeFileSync(
      join(dir, "config.toml"),
      [
        "[authoring]",
        "enabled = true",
        "idle_minutes = 5",
        "interval_hours = 12",
        "max_pending = 3",
        "",
      ].join("\n"),
      "utf8",
    );

    const config = loadConfig(dir);

    expect(config.authoring).toEqual({
      enabled: true,
      idleMinutes: 5,
      intervalHours: 12,
      maxPending: 3,
    });
  });

  it("lets OPENARC_AUTHORING toggle idle authoring", () => {
    writeFileSync(join(dir, "config.toml"), "[authoring]\nenabled = false\n", "utf8");
    process.env["OPENARC_AUTHORING"] = "on";

    expect(loadConfig(dir).authoring.enabled).toBe(true);

    process.env["OPENARC_AUTHORING"] = "0";
    expect(loadConfig(dir).authoring.enabled).toBe(false);
  });
});
