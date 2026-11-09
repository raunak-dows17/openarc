import { Box, Text, useInput } from "ink";
import { useMemo, useState } from "react";
import { COMMANDS, suggestCommands, type CommandSpec } from "../commands";

export function CommandPalette({
  onSelect,
  onClose,
}: {
  onSelect: (command: CommandSpec) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const results = useMemo(() => {
    if (!query.trim()) return COMMANDS.slice(0, 16);
    return suggestCommands(`/${query}`, 16);
  }, [query]);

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
      setQuery((value) => `${value}${input}`.slice(0, 32));
      setIndex(0);
    }
  });

  const start = results.length > 12 ? Math.max(0, Math.min(index - 5, results.length - 12)) : 0;
  const visible = results.slice(start, start + 12);

  return (
    <Box marginTop={1} borderStyle="round" borderColor="cyan" paddingX={1} flexDirection="column">
      <Box>
        <Text bold color="cyan">
          Command palette
        </Text>
        <Text dimColor>  ↑↓ choose · enter insert · esc close</Text>
      </Box>
      <Box marginTop={1}>
        <Text color="cyan">/</Text>
        <Text>{query || "type a command…"}</Text>
      </Box>
      {visible.length === 0 ? (
        <Text dimColor>No matching command.</Text>
      ) : (
        visible.map((command, offset) => {
          const actual = start + offset;
          const selected = actual === index;
          return (
            <Box key={command.name}>
              <Text color={selected ? "black" : "cyan"} backgroundColor={selected ? "cyan" : undefined}>
                {selected ? "›" : " "} /{command.name.padEnd(13)}
              </Text>
              <Text dimColor={!selected}>{command.summary}</Text>
            </Box>
          );
        })
      )}
      {results.length > 12 ? (
        <Text dimColor>{`${index + 1} of ${results.length}`}</Text>
      ) : null}
    </Box>
  );
}
