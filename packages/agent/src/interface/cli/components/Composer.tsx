import { Box, Text } from "ink";
import TextInput from "ink-text-input";
import { commandHint, suggestCommands } from "../commands";
import { useTheme } from "../theme";

export function Composer({
  value,
  onChange,
  onSubmit,
  focused = true,
  busy = false,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  focused?: boolean;
  busy?: boolean;
}) {
  const { theme } = useTheme();
  const suggestions = suggestCommands(value, 6);
  const hint = commandHint(value);

  return (
    <Box flexDirection="column">
      {suggestions.length > 0 && !value.includes(" ") ? (
        <Box flexDirection="column" marginBottom={1} paddingLeft={2}>
          {suggestions.map((command) => (
            <Box key={command.name}>
              <Text color={theme.accent}>{`/${command.name}`.padEnd(14)}</Text>
              <Text dimColor>{command.summary}</Text>
            </Box>
          ))}
        </Box>
      ) : null}
      {hint ? (
        <Box paddingLeft={2}>
          <Text dimColor>{hint}</Text>
        </Box>
      ) : null}
      <Box
        borderStyle={focused ? "round" : "single"}
        borderColor={focused ? theme.accent : theme.border}
        paddingX={1}
      >
        <Text color={focused ? theme.accent : theme.muted}>{busy ? "… " : "❯ "}</Text>
        {busy ? (
          <Text dimColor>working — esc cancels</Text>
        ) : (
          <TextInput
            value={value}
            onChange={(next) => {
              const newline = next.search(/[\r\n]/);
              if (newline === -1) {
                onChange(next);
                return;
              }
              const head = next.slice(0, newline).replace(/[\r\n]/g, "");
              const rest = next.slice(newline + 1).replace(/[\r\n]/g, "");
              onChange(rest);
              if (head.trim()) onSubmit(head);
            }}
            onSubmit={(next) => {
              onChange("");
              onSubmit(next);
            }}
            placeholder="ask anything, or type / for commands"
          />
        )}
      </Box>
    </Box>
  );
}
