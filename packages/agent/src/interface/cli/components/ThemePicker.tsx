import { Box, Text, useInput } from "ink";
import { useState } from "react";
import { THEMES, THEME_ORDER, useTheme, type ThemeName } from "../theme";

export function ThemePicker({ onClose }: { onClose: () => void }) {
  const { theme, name, setTheme } = useTheme();
  const [index, setIndex] = useState(Math.max(0, THEME_ORDER.indexOf(name)));

  useInput((input, key) => {
    if (key.escape) {
      onClose();
      return;
    }
    if (key.upArrow || input === "k") setIndex((value) => Math.max(0, value - 1));
    if (key.downArrow || input === "j") setIndex((value) => Math.min(THEME_ORDER.length - 1, value + 1));
    if (key.return) {
      const chosen = THEME_ORDER[index];
      if (chosen) {
        setTheme(chosen);
        onClose();
      }
    }
  });

  return (
    <Box marginTop={1} borderStyle="round" borderColor={theme.accent} paddingX={1} flexDirection="column">
      <Box justifyContent="space-between">
        <Text bold color={theme.accent}>
          Theme
        </Text>
        <Text dimColor>↑↓ choose · enter apply · esc close</Text>
      </Box>
      {THEME_ORDER.map((entry: ThemeName, position) => {
        const selected = position === index;
        const palette = THEMES[entry];
        return (
          <Text
            key={entry}
            color={selected ? "black" : theme.text}
            backgroundColor={selected ? theme.selection : undefined}
          >
            {`${selected ? "›" : " "} ${entry.padEnd(10)} `}
            <Text color={selected ? "black" : palette.accent}>{"● "}</Text>
            <Text color={selected ? "black" : palette.success}>{"● "}</Text>
            <Text color={selected ? "black" : palette.warning}>{"● "}</Text>
            <Text color={selected ? "black" : palette.danger}>{"● "}</Text>
            <Text color={selected ? "black" : palette.muted}>{"●"}</Text>
          </Text>
        );
      })}
    </Box>
  );
}
