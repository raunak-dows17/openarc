import { Box, Text } from "ink";
import type { ApprovalRequest } from "../../../domain/ports/platform";

export interface PendingApproval {
  request: ApprovalRequest;
}

function clip(value: string, limit = 600): string {
  const clean = value.replace(/\r/g, "");
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}

function valueText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function preview(request: ApprovalRequest): string[] {
  const args = request.call.args;
  const lines: string[] = [];

  const path = typeof args["path"] === "string" ? args["path"] : undefined;
  const command = typeof args["command"] === "string" ? args["command"] : undefined;
  const url = typeof args["url"] === "string" ? args["url"] : undefined;

  if (path) lines.push(`path: ${path}`);
  if (command) lines.push(`command: ${command}`);
  if (url) lines.push(`url: ${url}`);

  const oldText = typeof args["oldText"] === "string" ? args["oldText"] : undefined;
  const newText = typeof args["newText"] === "string" ? args["newText"] : undefined;
  if (oldText !== undefined || newText !== undefined) {
    lines.push("change:");
    if (oldText) lines.push(`- ${clip(oldText, 240)}`);
    if (newText) lines.push(`+ ${clip(newText, 240)}`);
  }

  const content = typeof args["content"] === "string" ? args["content"] : undefined;
  if (content !== undefined) {
    lines.push("new content:");
    lines.push(clip(content, 500));
  }

  if (lines.length === 0) {
    for (const [key, value] of Object.entries(args)) {
      const text = valueText(value);
      if (!text) continue;
      lines.push(`${key}: ${clip(text, 180)}`);
    }
  }

  if (lines.length === 0) lines.push("(no arguments)");
  return lines;
}

export function ApprovalCard({ pending }: { pending: PendingApproval }) {
  const { request } = pending;
  const permissions = request.manifest.permissions;
  const risky = permissions.includes("dangerous") || permissions.includes("shell") || permissions.includes("write");

  return (
    <Box marginTop={1} borderStyle="round" borderColor={risky ? "yellow" : "cyan"} paddingX={1} flexDirection="column">
      <Box>
        <Text bold color={risky ? "yellow" : "cyan"}>
          Approval required
        </Text>
        <Text dimColor>{`  ·  ${request.manifest.title || request.call.name}`}</Text>
      </Box>
      <Text dimColor>{request.reason}</Text>
      {preview(request).map((line, index) => (
        <Text key={`${request.call.id}-${index}`}>{line}</Text>
      ))}
      <Text dimColor>
        permissions: {permissions.length > 0 ? permissions.join(", ") : "none"}
      </Text>
      <Text color="yellow">
        y allow once · a allow this tool for this session · n deny
      </Text>
    </Box>
  );
}
