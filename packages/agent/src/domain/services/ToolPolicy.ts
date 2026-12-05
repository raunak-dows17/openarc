import { isAbsolute, relative, resolve } from "node:path";
import type { ToolCall, ToolManifest } from "../entities";

export type PolicyMode = "dangerous" | "all" | "none";
export type PolicyAction = "allow" | "ask" | "deny";

export interface PolicyVerdict {
  action: PolicyAction;
  reason: string;
}

const CATASTROPHIC: Array<[RegExp, string]> = [
  [/\bsudo\b/, "sudo is never allowed"],
  [/\brm\s+(-[a-z]*[rf][a-z]*\s+)+(\/|~|\$HOME)(\s|$)/i, "refusing to delete a home or root path"],
  [/\bmkfs\b/, "refusing to format a filesystem"],
  [/\bdd\s+if=/, "refusing raw disk writes"],
  [/:\s*\(\s*\)\s*\{/, "refusing fork bombs"],
  [/\b(shutdown|reboot|halt)\b/, "refusing to power off the machine"],
  [/\bdiskutil\s+(erase|reformat)/i, "refusing to erase a disk"],
];

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export class ToolPolicy {
  constructor(
    private readonly config: {
      mode: PolicyMode;
      workspaceRoot: string;
      networkEnabled: boolean;
    },
  ) {}

  evaluate(call: ToolCall, manifest: ToolManifest): PolicyVerdict {
    const perms = new Set(manifest.permissions);

    if (call.name === "shell_run") {
      const command = str(call.args["command"]) ?? "";
      for (const [pattern, reason] of CATASTROPHIC) {
        if (pattern.test(command)) return { action: "deny", reason };
      }
      if (this.config.mode === "none") return { action: "allow", reason: "auto-approved policy" };
      return { action: "ask", reason: "shell commands can change your machine" };
    }

    if (perms.has("write") || perms.has("dangerous")) {
      const target = str(call.args["path"]) ?? str(call.args["filePath"]);
      if (target && !this.isInsideWorkspace(target)) {
        return {
          action: "deny",
          reason: `path escapes the workspace (${this.config.workspaceRoot})`,
        };
      }
      if (this.config.mode === "none") return { action: "allow", reason: "auto-approved policy" };
      return { action: "ask", reason: "this tool can modify files" };
    }

    if (perms.has("network")) {
      if (!this.config.networkEnabled) {
        return { action: "deny", reason: "network tools are disabled in config" };
      }
      return { action: "allow", reason: "read-only network access" };
    }

    if (perms.has("read") || perms.has("memory")) {
      return { action: "allow", reason: "read-only" };
    }

    if (this.config.mode === "all") {
      return { action: "ask", reason: "policy asks for every tool" };
    }

    return { action: "allow", reason: "no sensitive permissions" };
  }

  isInsideWorkspace(target: string): boolean {
    if (target.includes("\0")) return false;
    const root = resolve(this.config.workspaceRoot);
    const absolute = isAbsolute(target) ? resolve(target) : resolve(root, target);
    const rel = relative(root, absolute);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  }
}
