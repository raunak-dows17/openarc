import { Box, Text, useInput } from "ink";
import { useState } from "react";
import type { Citation } from "../../../domain/entities";
import { useTheme } from "../theme";

export function SourceInspector({
  sources,
  start,
  onClose,
}: {
  sources: Citation[];
  start: number;
  onClose: () => void;
}) {
  const { theme } = useTheme();
  const [index, setIndex] = useState(Math.max(0, Math.min(start, sources.length - 1)));
  const source = sources[index];

  useInput((input, key) => {
    if (key.escape) {
      onClose();
      return;
    }
    if (key.leftArrow || input === "h") setIndex((value) => Math.max(0, value - 1));
    if (key.rightArrow || input === "l") setIndex((value) => Math.min(sources.length - 1, value + 1));
  });

  if (!source) {
    return (
      <Box borderStyle="round" borderColor={theme.border} paddingX={1}>
        <Text dimColor>No sources in the last turn. esc closes.</Text>
      </Box>
    );
  }

  return (
    <Box
      marginTop={1}
      borderStyle="round"
      borderColor={theme.accent}
      paddingX={1}
      flexDirection="column"
    >
      <Box justifyContent="space-between">
        <Text bold color={theme.accent}>
          {`Source ${index + 1}/${sources.length}`}
        </Text>
        <Text dimColor>←→ browse · esc close</Text>
      </Box>
      <Text bold>{source.title ?? "untitled"}</Text>
      <Text color={theme.accent}>{source.url}</Text>
      <Text dimColor>
        {`fetched ${source.fetchedAt.toISOString().slice(0, 19).replace("T", " ")}${source.stale ? " · stale, will re-verify" : " · fresh"}`}
      </Text>
    </Box>
  );
}
