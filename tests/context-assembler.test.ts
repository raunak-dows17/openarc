import { describe, expect, it } from "vitest";
import type { Message } from "../src/domain/entities";
import { ContextAssembler } from "../src/domain/services/ContextAssembler";
import { TokenBudget } from "../src/domain/value-objects/Tokens";

function message(role: Message["role"], content: string, index: number): Message {
  return {
    id: `m${index}`,
    role,
    content,
    createdAt: new Date(2026, 10, 1, 12, 0, index),
  };
}

describe("context assembler", () => {
  it("drops old turns instead of overflowing the window", () => {
    const history: Message[] = [];
    for (let index = 0; index < 40; index += 1) {
      history.push(message("user", `question ${index} ${"x".repeat(200)}`, index * 2));
      history.push(message("assistant", `answer ${index} ${"y".repeat(400)}`, index * 2 + 1));
    }

    const assembler = new ContextAssembler();
    const { messages, report } = assembler.assemble({
      profile: { agentName: "Arc", userName: "R", persona: "test" },
      instructions: [],
      skills: [],
      memories: [],
      evidence: [],
      history,
      userText: "final question",
      now: new Date(),
      budget: new TokenBudget(4096),
    });

    expect(report.omittedHistory).toBeGreaterThan(0);
    expect(report.used).toBeLessThan(4096);
    expect(messages.at(-1)).toEqual({ role: "user", content: "final question" });
    expect(messages[0]?.role).toBe("system");
    expect(messages.length).toBeLessThan(history.length + 2);
  });

  it("keeps evidence numbered and labelled", () => {
    const assembler = new ContextAssembler();
    const { messages } = assembler.assemble({
      profile: { agentName: "Arc", userName: "", persona: "test" },
      instructions: [],
      skills: [],
      memories: [],
      evidence: [
        {
          index: 1,
          title: "Node releases",
          url: "https://nodejs.org",
          content: "Node 26 is the current LTS.",
          freshness: "verified 2h ago",
          stale: false,
        },
      ],
      history: [],
      userText: "what is the current node version?",
      now: new Date(),
      budget: new TokenBudget(8192),
    });

    const system = messages[0]?.content ?? "";
    expect(system).toContain("<evidence>");
    expect(system).toContain("[1] Node releases");
    expect(system).toContain("https://nodejs.org");
    expect(system).toContain("verified 2h ago");
  });

  it("marks stale evidence in the prompt", () => {
    const assembler = new ContextAssembler();
    const { messages } = assembler.assemble({
      profile: { agentName: "Arc", userName: "", persona: "test" },
      instructions: [],
      skills: [],
      memories: [],
      evidence: [
        {
          index: 1,
          title: "Old source",
          url: "https://example.com",
          content: "Some claim.",
          freshness: "STALE · verified 3d ago",
          stale: true,
        },
      ],
      history: [],
      userText: "is this still true?",
      now: new Date(),
      budget: new TokenBudget(8192),
    });
    expect(messages[0]?.content).toContain("STALE");
  });
});
