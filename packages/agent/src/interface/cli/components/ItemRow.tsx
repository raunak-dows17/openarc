import { Box, Text } from "ink";

export type ItemRole = "user" | "assistant" | "tool" | "meta" | "error";

export interface Item {
  id: string;
  role: ItemRole;
  text: string;
  meta?: string;
  at?: Date;
  model?: string;
  durationMs?: number;
  tokens?: number;
  rating?: "good" | "bad";
}

function truncateLines(text: string, limit: number): string {
  const lines = text.split("\n");
  if (lines.length <= limit) return text;
  return `${lines.slice(0, limit).join("\n")}\n…`;
}

export function ItemRow({ item }: { item: Item }) {
  if (item.role === "user") {
    return (
      <Box marginTop={1}>
        <Text color="cyan">{"❯ "}</Text>
        <Text bold>{item.text}</Text>
      </Box>
    );
  }

  if (item.role === "tool") {
    const [title] = (item.meta ?? "tool").split(" · ");
    return (
      <Box marginTop={1} flexDirection="column">
        <Text dimColor>{`  ⚙ ${title ?? "tool"}${item.meta ? ` · ${item.meta.split(" · ").slice(1).join(" · ")}` : ""}`}</Text>
        <Box paddingLeft={4}>
          <Text dimColor>{truncateLines(item.text, 5).slice(0, 900)}</Text>
        </Box>
      </Box>
    );
  }

  if (item.role === "meta") {
    return (
      <Box marginTop={1} paddingLeft={2} flexDirection="column">
        <Text dimColor>{item.text}</Text>
        {item.meta ? <Text dimColor>{item.meta}</Text> : null}
      </Box>
    );
  }

  if (item.role === "error") {
    return (
      <Box marginTop={1} borderStyle="round" borderColor="red" paddingX={1} flexDirection="column">
        <Text color="red" bold>
          {item.text.split("\n")[0]}
        </Text>
        {item.text.split("\n").slice(1).map((line, index) => (
          <Text key={`${item.id}-${index}`} dimColor>
            {line}
          </Text>
        ))}
      </Box>
    );
  }

  return (
    <Box marginTop={1} flexDirection="column">
      <Text>{item.text}</Text>
      {item.meta ? <Text dimColor>{item.meta}</Text> : null}
    </Box>
  );
}
