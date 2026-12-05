import { describe, expect, it } from "vitest";
import type { ApprovalRequest } from "../src/domain/ports/platform";
import type { ToolManifest } from "../src/domain/entities";
import { TelegramApprovalGateway } from "../src/interface/telegram/TelegramApprovals";
import { FakeTelegramApi, callbackQuery } from "./helpers/telegram";

const manifest: ToolManifest = {
  name: "shell_run",
  title: "Run a shell command",
  description: "Run a command in the workspace",
  parameters: { type: "object", properties: {} },
  permissions: ["shell"],
  timeoutMs: 30_000,
  maxOutputChars: 4_000,
};

function request(sessionId = "session-1"): ApprovalRequest {
  return {
    call: { id: "call-1", name: "shell_run", args: { command: "ls" } },
    manifest,
    reason: "shell commands ask before running",
    sessionId,
  };
}

function buttonData(api: FakeTelegramApi, index = 0): string {
  const button = api.sent[0]?.options?.inlineKeyboard?.[0]?.[index];
  if (!button?.callbackData) throw new Error("no callback data");
  return button.callbackData;
}

async function waitFor(check: () => boolean, timeoutMs = 1_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function gateway(api: FakeTelegramApi, timeoutMs = 100) {
  return new TelegramApprovalGateway({
    api,
    chatForSession: (sessionId) => (sessionId === "session-1" ? "42" : undefined),
    timeoutMs,
    newId: () => "abc",
    log: () => {},
  });
}

describe("telegram approvals", () => {
  it("prompts in the right chat and resolves approve", async () => {
    const api = new FakeTelegramApi();
    const approvals = gateway(api);

    const decision = approvals.request(request());
    await waitFor(() => api.sent.length === 1);

    const prompt = api.sent[0];
    expect(prompt?.chatId).toBe("42");
    expect(prompt?.text).toContain("Approval needed");
    expect(prompt?.text).toContain("shell_run");
    expect(prompt?.text).toContain("shell commands ask before running");
    expect(prompt?.options?.inlineKeyboard?.[0]?.map((button) => button.text)).toEqual([
      "Approve",
      "Always allow",
      "Deny",
    ]);

    expect(await approvals.handleCallback(callbackQuery(buttonData(api, 0)))).toBe(true);
    await expect(decision).resolves.toBe("approve");
    await waitFor(() => api.edits.length === 1);
    expect(api.edits[0]?.text).toContain("Approved");
    expect(api.answers.at(-1)?.text).toBe("Approved.");
    expect(approvals.pendingCount).toBe(0);
  });

  it("remembers 'always' per chat and tool", async () => {
    const api = new FakeTelegramApi();
    const approvals = gateway(api);

    const first = approvals.request(request());
    await waitFor(() => api.sent.length === 1);
    await approvals.handleCallback(callbackQuery(buttonData(api, 1)));
    await expect(first).resolves.toBe("always");

    await expect(approvals.request(request())).resolves.toBe("approve");
    expect(api.sent).toHaveLength(1);
  });

  it("denies on the deny button", async () => {
    const api = new FakeTelegramApi();
    const approvals = gateway(api);

    const decision = approvals.request(request());
    await waitFor(() => api.sent.length === 1);
    await approvals.handleCallback(callbackQuery(buttonData(api, 2)));
    await expect(decision).resolves.toBe("deny");
    expect(api.answers.at(-1)?.text).toBe("Denied.");
  });

  it("denies after the timeout", async () => {
    const api = new FakeTelegramApi();
    const approvals = gateway(api, 10);

    await expect(approvals.request(request())).resolves.toBe("deny");
    await waitFor(() => api.edits.length === 1);
    expect(api.edits[0]?.text).toContain("Timed out — denied.");
    expect(approvals.pendingCount).toBe(0);
  });

  it("rejects callbacks from another chat and leaves the request pending", async () => {
    const api = new FakeTelegramApi();
    const approvals = gateway(api);

    const decision = approvals.request(request());
    await waitFor(() => api.sent.length === 1);
    const data = buttonData(api, 0);

    expect(
      await approvals.handleCallback(callbackQuery(data, { chatId: 99 })),
    ).toBe(true);
    expect(api.answers.at(-1)?.text).toContain("another chat");
    expect(approvals.pendingCount).toBe(1);

    approvals.dispose();
    await expect(decision).resolves.toBe("deny");
    expect(approvals.pendingCount).toBe(0);
  });

  it("denies without prompting when the session has no chat", async () => {
    const api = new FakeTelegramApi();
    const approvals = gateway(api);

    await expect(approvals.request(request("unknown"))).resolves.toBe("deny");
    expect(api.sent).toHaveLength(0);

    await expect(
      approvals.request({ ...request(), sessionId: undefined }),
    ).resolves.toBe("deny");
    expect(api.sent).toHaveLength(0);
  });

  it("denies when the prompt cannot be sent", async () => {
    const api = new FakeTelegramApi();
    api.failSend = new Error("network down");
    const approvals = gateway(api);

    await expect(approvals.request(request())).resolves.toBe("deny");
    expect(approvals.pendingCount).toBe(0);
  });

  it("does not hang when shutdown races an in-flight prompt", async () => {
    const api = new FakeTelegramApi();
    let release!: () => void;
    api.sendGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const approvals = gateway(api);

    const decision = approvals.request(request());
    await new Promise((resolve) => setTimeout(resolve, 0));
    approvals.dispose();
    release();

    await expect(decision).resolves.toBe("deny");
    expect(approvals.pendingCount).toBe(0);
  });

  it("ignores callbacks that do not belong to the gateway", async () => {
    const api = new FakeTelegramApi();
    const approvals = gateway(api);

    expect(await approvals.handleCallback(callbackQuery("other:1"))).toBe(false);
    expect(api.answers).toHaveLength(0);

    expect(await approvals.handleCallback(callbackQuery("apr:missing:approve"))).toBe(true);
    expect(api.answers.at(-1)?.text).toContain("expired");
  });
});
