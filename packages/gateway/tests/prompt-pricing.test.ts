import { describe, expect, it } from "vitest";
import { cacheable, messageText, promptKey } from "../src/domain/prompt";
import { isVolatile, volatileReason } from "../src/domain/volatile";
import { estimateCost, normalizeModelName } from "../src/domain/pricing";
import { chatRequest } from "./helpers/fakes";

describe("prompt keys", () => {
  it("flattens string and content-part messages", () => {
    expect(messageText({ role: "user", content: "hi" })).toBe("hi");
    expect(
      messageText({
        role: "user",
        content: [
          { type: "text", text: "one" },
          { type: "image_url", image_url: { url: "http://x/y.png" } },
          { type: "text", text: "two" },
        ],
      }),
    ).toBe("one\ntwo");
    expect(messageText({ role: "assistant", content: null })).toBe("");
  });

  it("keeps roles and collapses whitespace", () => {
    const key = promptKey(
      chatRequest({
        messages: [
          { role: "system", content: "be   brief" },
          { role: "user", content: "  what is\n a monad? " },
        ],
      }),
    );
    expect(key).toBe("system: be brief\nuser: what is a monad?");
  });

  it("treats a reworded prompt as a different exact key", () => {
    const first = promptKey(chatRequest({ messages: [{ role: "user", content: "a" }] }));
    const second = promptKey(chatRequest({ messages: [{ role: "user", content: "b" }] }));
    expect(first).not.toBe(second);
  });
});

describe("cache eligibility", () => {
  it("accepts plain chat", () => {
    expect(cacheable(chatRequest()).ok).toBe(true);
  });

  it("refuses tool calls, empty prompts, and missing models", () => {
    expect(cacheable(chatRequest({ tools: [{ type: "function" }] })).ok).toBe(false);
    expect(cacheable(chatRequest({ messages: [] })).ok).toBe(false);
    expect(cacheable(chatRequest({ model: "" })).ok).toBe(false);
    expect(cacheable(chatRequest({ messages: [{ role: "user", content: "  " }] })).ok).toBe(false);
  });
});

describe("volatility", () => {
  it("flags time-sensitive questions", () => {
    expect(isVolatile("what is the latest node release?")).toBe(true);
    expect(isVolatile("bitcoin price right now")).toBe(true);
    expect(isVolatile("weather in Mumbai")).toBe(true);
    expect(isVolatile("who won the match score today")).toBe(true);
  });

  it("leaves durable questions alone", () => {
    expect(isVolatile("explain how TCP congestion control works")).toBe(false);
    expect(isVolatile("write a function that reverses a linked list")).toBe(false);
  });

  it("reports which cue fired", () => {
    expect(volatileReason("what is the latest node release?")).toBe("latest");
  });
});

describe("pricing", () => {
  it("normalises provider prefixes and tags", () => {
    expect(normalizeModelName("openai/gpt-4o-mini")).toBe("gpt-4o-mini");
    expect(normalizeModelName("qwen3:8b")).toBe("qwen3");
    expect(normalizeModelName("GPT-4O")).toBe("gpt-4o");
  });

  it("treats local inference as a known zero", () => {
    const cost = estimateCost({ promptTokens: 1000, completionTokens: 500, totalTokens: 1500 }, "qwen3:8b", true);
    expect(cost).toEqual({ usd: 0, known: true });
  });

  it("computes published list prices", () => {
    const cost = estimateCost(
      { promptTokens: 1_000_000, completionTokens: 1_000_000, totalTokens: 2_000_000 },
      "gpt-4o-mini",
      false,
    );
    expect(cost.known).toBe(true);
    expect(cost.usd).toBeCloseTo(0.75, 6);
  });

  it("matches a dated snapshot to its base model", () => {
    const cost = estimateCost(
      { promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000 },
      "gpt-4o-2024-08-06",
      false,
    );
    expect(cost.usd).toBeCloseTo(2.5, 6);
  });

  it("refuses to invent a price for an unknown cloud model", () => {
    const cost = estimateCost(
      { promptTokens: 1000, completionTokens: 1000, totalTokens: 2000 },
      "some-new-model",
      false,
    );
    expect(cost).toEqual({ usd: 0, known: false });
  });
});
