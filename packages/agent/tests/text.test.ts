import { describe, expect, it } from "vitest";
import {
  displayWidth,
  padEnd,
  padStart,
  truncate,
  wrapText,
} from "../src/interface/cli/text/width";
import {
  markdownLines,
  parseInline,
  wrapSpans,
} from "../src/interface/cli/text/markdown";
import { age, bar, gauge, percent, sparkline } from "../src/interface/cli/text/charts";
import {
  FOCUS_ORDER,
  initialUi,
  uiReducer,
  VIEWS,
  type UiState,
} from "../src/interface/cli/router";

describe("display width", () => {
  it("counts ascii, wide, and combining glyphs", () => {
    expect(displayWidth("abc")).toBe(3);
    expect(displayWidth("你好")).toBe(4);
    expect(displayWidth("e\u0301")).toBe(1);
    expect(displayWidth("●")).toBe(1);
  });

  it("truncates without splitting a wide glyph", () => {
    expect(truncate("abcdef", 4)).toBe("abc…");
    expect(truncate("abcdef", 10)).toBe("abcdef");
    expect(truncate("你好世界", 3)).toBe("你…");
    expect(truncate("abc", 0)).toBe("");
  });

  it("pads to a display width", () => {
    expect(padEnd("ab", 4)).toBe("ab  ");
    expect(padStart("ab", 4)).toBe("  ab");
    expect(padEnd("你好", 4)).toBe("你好");
  });

  it("wraps words and preserves explicit newlines", () => {
    expect(wrapText("one two three", 7)).toEqual(["one two", "three"]);
    expect(wrapText("a\nb", 10)).toEqual(["a", "b"]);
    expect(wrapText("", 10)).toEqual([""]);
  });

  it("breaks a word longer than the line", () => {
    expect(wrapText("abcdefgh", 3)).toEqual(["abc", "def", "gh"]);
  });
});

describe("inline markdown", () => {
  it("parses bold, italic, code, and links", () => {
    const spans = parseInline("a **b** *c* `d` [e](https://x.test)");
    expect(spans.find((span) => span.bold)?.text).toBe("b");
    expect(spans.find((span) => span.italic)?.text).toBe("c");
    expect(spans.find((span) => span.tone === "code")?.text).toBe("d");
    expect(spans.find((span) => span.text === "e")?.tone).toBe("accent");
    expect(spans.some((span) => span.text.includes("https://x.test"))).toBe(true);
  });

  it("does not treat an unmatched marker as formatting", () => {
    const spans = parseInline("a ** b");
    const text = spans.map((span) => span.text).join("");
    expect(text).toBe("a ** b");
    expect(spans.every((span) => !span.bold)).toBe(true);
  });
});

describe("span wrapping", () => {
  it("wraps spans at a width", () => {
    const lines = wrapSpans([{ text: "hello world" }], 5);
    expect(lines.map((line) => line.spans.map((span) => span.text).join(""))).toEqual([
      "hello",
      " worl",
      "d",
    ]);
  });

  it("keeps a gutter on every wrapped line", () => {
    const lines = wrapSpans([{ text: "abc" }], 10, "> ");
    expect(lines).toHaveLength(1);
    expect(lines[0]?.gutter).toBe("> ");
  });

  it("renders markdown structures as lines", () => {
    const lines = markdownLines(
      [
        "# Heading",
        "",
        "- first",
        "- second",
        "",
        "> quoted",
        "",
        "```ts",
        "const x = 1;",
        "```",
        "",
        "- [ ] task",
      ].join("\n"),
      40,
    );
    const text = lines
      .map((line) => `${line.gutter ?? ""}${line.spans.map((span) => span.text).join("")}`)
      .join("\n");
    expect(text).toContain("▌ Heading");
    expect(text).toContain("• first");
    expect(text).toContain("│ quoted");
    expect(text).toContain("const x = 1;");
    expect(text).toContain("└");
  });

  it("renders a horizontal rule for thematic breaks", () => {
    const lines = markdownLines("---", 10);
    expect(lines[0]?.spans[0]?.text.startsWith("─")).toBe(true);
  });
});

describe("charts", () => {
  it("draws gauges and bars with the right proportion", () => {
    expect(gauge(0, 10, 4)).toBe("▱▱▱▱");
    expect(gauge(10, 10, 4)).toBe("▰▰▰▰");
    expect(gauge(5, 10, 4)).toBe("▰▰▱▱");
    expect(bar(0, 10, 4)).toBe("░░░░");
    expect(bar(10, 10, 4)).toBe("████");
  });

  it("builds sparklines and percentages", () => {
    expect(sparkline([1, 2, 3], 10)).toHaveLength(3);
    expect(sparkline([], 10)).toBe("");
    expect(sparkline([5, 5, 5], 10)).toBe("▁▁▁");
    expect(percent(1, 4)).toBe("25%");
    expect(percent(1, 0)).toBe("0%");
  });

  it("formats relative ages", () => {
    const now = new Date("2026-11-02T12:00:00Z");
    expect(age(new Date("2026-11-02T11:59:30Z"), now)).toBe("30s");
    expect(age(new Date("2026-11-02T11:30:00Z"), now)).toBe("30m");
    expect(age(new Date("2026-11-02T09:00:00Z"), now)).toBe("3h");
    expect(age(new Date("2026-10-30T12:00:00Z"), now)).toBe("3d");
    expect(age(new Date("2026-08-01T12:00:00Z"), now)).toBe("3mo");
  });
});

describe("ui router", () => {
  it("starts on chat with a composer focus", () => {
    expect(initialUi()).toEqual({
      view: "chat",
      focus: "composer",
      sidebarIndex: 0,
      toasts: [],
    });
  });

  it("switches views and moves the sidebar selection", () => {
    const next = uiReducer(initialUi(), { type: "view", view: "memory" });
    expect(next.view).toBe("memory");
    expect(next.sidebarIndex).toBe(VIEWS.findIndex((entry) => entry.id === "memory"));

    const moved = uiReducer({ ...next, focus: "sidebar" }, { type: "sidebar-move", delta: 99 });
    expect(moved.sidebarIndex).toBe(VIEWS.length - 1);
    const clamped = uiReducer(moved, { type: "sidebar-move", delta: -99 });
    expect(clamped.sidebarIndex).toBe(0);
  });

  it("cycles focus forward and backward", () => {
    const forward = uiReducer(initialUi(), { type: "cycle-focus" });
    expect(forward.focus).toBe(FOCUS_ORDER[1]);
    const backward = uiReducer(initialUi(), { type: "cycle-focus", backwards: true });
    expect(backward.focus).toBe(FOCUS_ORDER[FOCUS_ORDER.length - 1]);
  });

  it("keeps at most three toasts and dismisses by id", () => {
    let state: UiState = initialUi();
    for (let id = 1; id <= 5; id += 1) {
      state = uiReducer(state, { type: "toast", toast: { id, text: `t${id}`, tone: "info" } });
    }
    expect(state.toasts.map((toast) => toast.id)).toEqual([3, 4, 5]);

    state = uiReducer(state, { type: "dismiss-toast", id: 4 });
    expect(state.toasts.map((toast) => toast.id)).toEqual([3, 5]);
  });
});
