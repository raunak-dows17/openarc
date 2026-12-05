import { Box, Text, useInput } from "ink";
import { useMemo, useState } from "react";
import { useTheme } from "../theme";
import { truncate } from "../text/width";

export function HistoryPalette({
  history,
  onSelect,
  onClose,
}: {
  history: string[];
  onSelect: (value: string) => void;
  onClose: () => void;
}) {
  const { theme } = useTheme();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const results = useMemo(() => {
    const ordered = [...history].reverse();
    const needle = query.trim().toLowerCase();
    if (!needle) return ordered.slice(0, 12);
    return ordered.filter((entry) => entry.toLowerCase().includes(needle)).slice(0, 12);
  }, [history, query]);

  useInput((input, key) => {
    if (key.escape) {
      onClose();
      return;
    }
    if (key.upArrow) {
      setIndex((value) => Math.max(0, value - 1));
      return;
    }
    if (key.downArrow) {
      setIndex((value) => Math.min(Math.max(0, results.length - 1), value + 1));
      return;
    }
    if (key.return) {
      const selected = results[index];
      if (selected) onSelect(selected);
      return;
    }
    if (key.backspace || key.delete) {
      setQuery((value) => value.slice(0, -1));
      setIndex(0);
      return;
    }
    if (key.ctrl || key.meta || key.tab) return;
    if (input.length > 0 && !input.includes("\u001b")) {
      setQuery((value) => `${value}${input}`.slice(0, 48));
      setIndex(0);
    }
  });

  return (
    <Box marginTop={1} borderStyle="round" borderColor={theme.accent} paddingX={1} flexDirection="column">
      <Box justifyContent="space-between">
        <Text bold color={theme.accent}>
          History
        </Text>
        <Text dimColor>↑↓ choose · enter insert · esc close</Text>
      </Box>
      <Box marginTop={1}>
        <Text color={theme.accent}>{"⌕ "}</Text>
        <Text>{query || "search previous prompts…"}</Text>
      </Box>
      {results.length === 0 ? (
        <Text dimColor>No matching history.</Text>
      ) : (
        results.map((entry, position) => {
          const selected = position === index;
          return (
            <Text
              key={`${position}-${entry.slice(0, 12)}`}
              color={selected ? "black" : theme.text}
              backgroundColor={selected ? theme.selection : undefined}
            >
              {`${selected ? "›" : " "} ${truncate(entry.replace(/\s+/g, " "), 90)}`}
            </Text>
          );
        })
      )}
    </Box>
  );
}
