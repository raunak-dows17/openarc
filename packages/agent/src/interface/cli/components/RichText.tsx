import { Text } from "ink";
import type { Line, Span } from "../text/markdown";
import { toneColor, type Theme } from "../theme";

function SpanText({ item, theme }: { item: Span; theme: Theme }) {
  const color = toneColor(theme, item.tone);
  return (
    <Text
      {...(color ? { color } : {})}
      {...(item.bold ? { bold: true } : {})}
      {...(item.italic ? { italic: true } : {})}
      {...(item.dim ? { dimColor: true } : {})}
    >
      {item.text}
    </Text>
  );
}

export function LineText({ line, theme }: { line: Line; theme: Theme }) {
  return (
    <Text>
      {line.gutter ? <Text dimColor>{line.gutter}</Text> : null}
      {line.spans.map((item, index) => (
        <SpanText key={index} item={item} theme={theme} />
      ))}
    </Text>
  );
}
