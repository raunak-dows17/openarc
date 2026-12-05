import { Box, Text, useInput } from "ink";
import { useEffect, useMemo, useState } from "react";
import type { Citation } from "../../../domain/entities";
import { useTheme } from "../theme";
import { markdownLines, wrapSpans, type Line, type Span } from "../text/markdown";
import { truncate } from "../text/width";
import { LineText } from "../components/RichText";
import type { Item } from "../components/ItemRow";

function blank(): Line {
  return { spans: [{ text: "" }] };
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function clockOf(date: Date | undefined): string {
  if (!date) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function buildLines(
  items: Item[],
  live: string,
  sources: Citation[],
  width: number,
  verboseTools: boolean,
): Line[] {
  const lines: Line[] = [];

  const gap = () => {
    const last = lines[lines.length - 1];
    if (!last || last.spans.some((span) => span.text.trim().length > 0)) lines.push(blank());
  };

  for (const item of items) {
    if (item.role === "user") {
      gap();
      lines.push(
        ...wrapSpans(
          [
            { text: "❯ ", tone: "accent", bold: true },
            { text: item.text, bold: true },
          ],
          width,
        ),
      );
      continue;
    }

    if (item.role === "tool") {
      const [name, ...rest] = (item.meta ?? "tool").split(" · ");
      const failed = item.meta?.includes("failed") ?? false;
      lines.push({
        spans: [
          { text: "  ⚙ ", tone: failed ? "danger" : "warning" },
          { text: name ?? "tool", tone: failed ? "danger" : "warning" },
          { text: `  ${rest.join(" · ")}`, dim: true },
        ],
      });
      if (verboseTools && item.text.trim()) {
        lines.push(
          ...markdownLines(item.text, Math.max(10, width - 4)).map((line) => ({
            ...line,
            gutter: `    ${line.gutter ?? ""}`,
          })),
        );
      }
      continue;
    }

    if (item.role === "meta") {
      gap();
      lines.push(...wrapSpans([{ text: item.text, dim: true }], width, "  "));
      if (item.meta) lines.push(...wrapSpans([{ text: item.meta, dim: true }], width, "  "));
      continue;
    }

    if (item.role === "error") {
      gap();
      const [head, ...body] = item.text.split("\n");
      lines.push({
        spans: [
          { text: "× ", tone: "danger", bold: true },
          { text: head ?? "error", tone: "danger", bold: true },
        ],
      });
      for (const line of body) {
        lines.push(...wrapSpans([{ text: line, dim: true }], width, "  "));
      }
      continue;
    }

    gap();
    const meta = [
      item.model,
      item.durationMs !== undefined ? `${(item.durationMs / 1000).toFixed(1)}s` : undefined,
      item.tokens ? `${item.tokens} tok` : undefined,
      item.at ? clockOf(item.at) : undefined,
    ]
      .filter(Boolean)
      .join(" · ");
    if (meta) {
      lines.push({
        spans: [
          { text: "◉ ", tone: "accent" },
          { text: meta, dim: true },
        ],
      });
    }
    lines.push(...markdownLines(item.text, width));
    if (item.rating) {
      lines.push({
        spans: [
          {
            text: item.rating === "good" ? "  ✓ rated good" : "  ✕ rated bad",
            tone: item.rating === "good" ? "success" : "danger",
            dim: true,
          },
        ],
      });
    }
  }

  if (live.trim()) {
    gap();
    lines.push({
      spans: [
        { text: "◉ ", tone: "accent" },
        { text: "streaming", dim: true },
      ],
    });
    lines.push(...markdownLines(`${live}▏`, width));
  }

  if (sources.length > 0) {
    gap();
    const spans: Span[] = [{ text: "evidence  ", tone: "muted", dim: true }];
    sources.slice(0, 9).forEach((source, index) => {
      spans.push({ text: `[${index + 1}] `, tone: "accent" });
      spans.push({ text: `${truncate(hostOf(source.url), 24)}  `, dim: true });
    });
    lines.push(...wrapSpans(spans, width));
  }

  if (lines.length === 0) {
    lines.push({
      spans: [
        { text: "  ◉ ", tone: "accent" },
        { text: "Ask a question, or type / for commands. I will cite what I can verify.", dim: true },
      ],
    });
  }
  return lines;
}

export function ChatView({
  items,
  live,
  streaming,
  sources,
  width,
  height,
  active,
  onRate,
  onSource,
}: {
  items: Item[];
  live: string;
  streaming: boolean;
  sources: Citation[];
  width: number;
  height: number;
  active: boolean;
  onRate: (rating: "good" | "bad") => void;
  onSource: (index: number) => void;
}) {
  const { theme } = useTheme();
  const [verboseTools, setVerboseTools] = useState(false);
  const [scroll, setScroll] = useState(0);
  const usableWidth = Math.max(12, width - 2);
  const lines = useMemo(
    () => buildLines(items, live, sources, usableWidth, verboseTools),
    [items, live, sources, usableWidth, verboseTools],
  );

  const scrollable = lines.length > height;
  const visibleCount = Math.max(1, height - (scrollable ? 1 : 0));
  const maxScroll = Math.max(0, lines.length - visibleCount);
  const offset = Math.max(0, maxScroll - scroll);
  const visible = lines.slice(offset, offset + visibleCount);

  useEffect(() => {
    setScroll((current) => Math.min(current, maxScroll));
  }, [maxScroll]);

  useInput(
    (input, key) => {
      if (key.pageUp || (key.ctrl && input === "u")) {
        setScroll((value) => Math.min(maxScroll, value + Math.max(1, Math.floor(visibleCount * 0.8))));
        return;
      }
      if (key.pageDown || (key.ctrl && input === "d")) {
        setScroll((value) => Math.max(0, value - Math.max(1, Math.floor(visibleCount * 0.8))));
        return;
      }
      if (key.home) {
        setScroll(maxScroll);
        return;
      }
      if (key.end) {
        setScroll(0);
        return;
      }
      if (key.upArrow) {
        setScroll((value) => Math.min(maxScroll, value + 1));
        return;
      }
      if (key.downArrow) {
        setScroll((value) => Math.max(0, value - 1));
        return;
      }
      if (input === "g" && !streaming) {
        onRate("good");
        return;
      }
      if (input === "b" && !streaming) {
        onRate("bad");
        return;
      }
      if (input === "t") {
        setVerboseTools((value) => !value);
        return;
      }
      const digit = Number(input);
      if (Number.isInteger(digit) && digit >= 1 && digit <= 9 && sources[digit - 1]) {
        onSource(digit - 1);
      }
    },
    { isActive: active },
  );

  return (
    <Box flexDirection="column" width={width} height={height}>
      {scrollable ? (
        <Box justifyContent="space-between">
          <Text dimColor>{offset > 0 ? `▲ ${offset} earlier line${offset === 1 ? "" : "s"}` : ""}</Text>
          <Text dimColor>{`${Math.round(((offset + visibleCount) / lines.length) * 100)}%`}</Text>
        </Box>
      ) : null}
      {visible.map((line, index) => (
        <LineText key={`${offset}-${index}`} line={line} theme={theme} />
      ))}
      {streaming ? null : lines.length > 0 && offset + visibleCount < lines.length ? (
        <Text dimColor>{`▼ ${lines.length - offset - visibleCount} newer line${lines.length - offset - visibleCount === 1 ? "" : "s"}`}</Text>
      ) : null}
    </Box>
  );
}
