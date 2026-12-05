import { Box, Text, useInput } from "ink";
import { useMemo, useState } from "react";
import { groupedCommands } from "../commands";

export function HelpOverlay({ onClose }: { onClose: () => void }) {
  const [filter, setFilter] = useState("");
  const groups = useMemo(() => groupedCommands(filter), [filter]);

  useInput((input, key) => {
    if (key.escape) {
      onClose();
      return;
    }
    if (key.backspace || key.delete) {
      setFilter((value) => value.slice(0, -1));
      return;
    }
    if (key.ctrl || key.meta || key.return || key.tab) return;
    if (input.length > 0 && !input.includes("\u001b")) {
      setFilter((value) => `${value}${input}`.slice(0, 40));
    }
  });

  return (
    <Box marginTop={1} borderStyle="round" borderColor="cyan" paddingX={1} flexDirection="column">
      <Box>
        <Text bold color="cyan">
          Commands
        </Text>
        <Text dimColor>  type to filter · esc close</Text>
      </Box>
      {filter ? <Text dimColor>{`filter: ${filter}`}</Text> : null}
      {groups.length === 0 ? (
        <Text dimColor>No matching commands.</Text>
      ) : (
        groups.map((group) => (
          <Box key={group.category} flexDirection="column" marginTop={1}>
            <Text bold dimColor>
              {group.category}
            </Text>
            {group.commands.map((command) => (
              <Box key={command.name}>
                <Text color="cyan">{`/${command.name}`.padEnd(14)}</Text>
                <Text dimColor>{command.summary}</Text>
              </Box>
            ))}
          </Box>
        ))
      )}
      <Box marginTop={1} flexDirection="column">
        <Text bold dimColor>
          Keys
        </Text>
        <Text dimColor>ctrl+k  command palette</Text>
        <Text dimColor>ctrl+r  prompt history</Text>
        <Text dimColor>ctrl+g  this help</Text>
        <Text dimColor>ctrl+t  colour theme</Text>
        <Text dimColor>ctrl+n  new session</Text>
        <Text dimColor>ctrl+1-7  jump to a view</Text>
        <Text dimColor>tab     cycle composer, view, sidebar</Text>
        <Text dimColor>esc     cancel a turn, close a panel, or clear the composer</Text>
        <Text dimColor>PgUp/Dn scroll the transcript (view focus)</Text>
        <Text dimColor>g / b   rate the last answer (view focus)</Text>
        <Text dimColor>enter   send or activate</Text>
      </Box>
    </Box>
  );
}
