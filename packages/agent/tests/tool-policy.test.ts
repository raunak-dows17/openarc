import { describe, expect, it } from "vitest";
import type { ToolCall, ToolManifest } from "../src/domain/entities";
import { ToolPolicy, type PolicyMode } from "../src/domain/services/ToolPolicy";

function manifest(name: string, permissions: ToolManifest["permissions"]): ToolManifest {
  return {
    name,
    title: name,
    description: name,
    parameters: { type: "object", properties: {} },
    permissions,
    timeoutMs: 1000,
    maxOutputChars: 1000,
  };
}

function call(name: string, args: Record<string, unknown> = {}): ToolCall {
  return { id: "c1", name, args };
}

function policy(mode: PolicyMode = "dangerous", networkEnabled = true): ToolPolicy {
  return new ToolPolicy({ mode, workspaceRoot: "/work/space", networkEnabled });
}

describe("tool policy", () => {
  it("allows read-only and memory tools without asking", () => {
    expect(policy().evaluate(call("fs_read"), manifest("fs_read", ["read"]))).toEqual({
      action: "allow",
      reason: "read-only",
    });
    expect(policy().evaluate(call("memory_recall"), manifest("memory_recall", ["memory"]))).toEqual({
      action: "allow",
      reason: "read-only",
    });
    expect(policy().evaluate(call("web_search"), manifest("web_search", ["network"]))).toEqual({
      action: "allow",
      reason: "read-only network access",
    });
  });

  it("asks before writes and shell commands", () => {
    expect(policy().evaluate(call("fs_write", { path: "a.md" }), manifest("fs_write", ["write"]))).toEqual({
      action: "ask",
      reason: "this tool can modify files",
    });
    expect(
      policy().evaluate(call("shell_run", { command: "ls" }), manifest("shell_run", ["shell"])),
    ).toEqual({ action: "ask", reason: "shell commands can change your machine" });
  });

  it("denies writes that escape the workspace", () => {
    const verdict = policy().evaluate(
      call("fs_write", { path: "../../etc/passwd" }),
      manifest("fs_write", ["write"]),
    );
    expect(verdict.action).toBe("deny");
    expect(verdict.reason).toContain("escapes the workspace");

    expect(policy().evaluate(call("fs_write", { path: "/etc/passwd" }), manifest("fs_write", ["write"])).action).toBe(
      "deny",
    );
  });

  it("allows writes inside the workspace after approval", () => {
    const verdict = policy().evaluate(
      call("fs_write", { path: "notes/today.md" }),
      manifest("fs_write", ["write"]),
    );
    expect(verdict.action).toBe("ask");
    expect(policy("none").evaluate(call("fs_write", { path: "notes.md" }), manifest("fs_write", ["write"]))).toEqual({
      action: "allow",
      reason: "auto-approved policy",
    });
  });

  it("rejects catastrophic shell commands even when approvals are off", () => {
    const catastrophic = [
      "sudo rm -rf /",
      "rm -rf ~",
      "mkfs.ext4 /dev/sda1",
      "dd if=/dev/zero of=/dev/sda",
      "shutdown -h now",
      ":(){ :|:& };:",
    ];
    for (const command of catastrophic) {
      const verdict = policy("none").evaluate(call("shell_run", { command }), manifest("shell_run", ["shell"]));
      expect(verdict.action, command).toBe("deny");
    }
  });

  it("allows ordinary shell commands when approvals are disabled", () => {
    expect(
      policy("none").evaluate(call("shell_run", { command: "pnpm test" }), manifest("shell_run", ["shell"])),
    ).toEqual({ action: "allow", reason: "auto-approved policy" });
  });

  it("denies network tools when networking is off", () => {
    const verdict = policy("dangerous", false).evaluate(call("web_open"), manifest("web_open", ["network"]));
    expect(verdict.action).toBe("deny");
    expect(verdict.reason).toContain("disabled");
  });

  it("asks for every tool in 'all' mode except sensitive denials", () => {
    const verdict = policy("all").evaluate(call("time_now"), manifest("time_now", []));
    expect(verdict.action).toBe("ask");
  });

  it("treats absolute paths inside the workspace as safe", () => {
    const policyInstance = policy();
    expect(policyInstance.isInsideWorkspace("/work/space/src/index.ts")).toBe(true);
    expect(policyInstance.isInsideWorkspace("/work/space")).toBe(true);
    expect(policyInstance.isInsideWorkspace("/work/space/../other")).toBe(false);
    expect(policyInstance.isInsideWorkspace("src/index.ts")).toBe(true);
  });
});
