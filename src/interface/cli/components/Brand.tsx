import { Box, Text } from "ink";
import {
  ARC_TAGLINE,
  ARC_WORDMARK,
  reactorArt,
  reactorLines,
  type ReactorState,
} from "../brand";

const STATE_COLOR: Record<ReactorState, string> = {
  idle: "cyan",
  thinking: "cyan",
  tool: "yellow",
  waiting: "yellow",
  error: "red",
  offline: "gray",
};

export function ArcReactor({
  state,
  frame = 0,
  compact = false,
}: {
  state: ReactorState;
  frame?: number;
  compact?: boolean;
}) {
  if (compact) {
    const glyph = state === "error" ? "×" : state === "tool" ? "◆" : state === "waiting" ? "◌" : state === "thinking" ? "◉" : "●";
    return <Text color={STATE_COLOR[state]}>{glyph}</Text>;
  }

  return (
    <Box flexDirection="column">
      {reactorLines(state, frame).map((line, index) => (
        <Text key={index} color={STATE_COLOR[state]}>
          {line}
        </Text>
      ))}
    </Box>
  );
}

export function BrandHeader({
  agentName,
  state,
  frame,
  provider,
}: {
  agentName: string;
  state: ReactorState;
  frame: number;
  provider: string;
}) {
  return (
    <Box>
      <ArcReactor state={state} frame={frame} />
      <Box flexDirection="column" marginLeft={2} justifyContent="center">
        <Text bold color="cyan">
          {ARC_WORDMARK}
        </Text>
        <Text dimColor>
          {agentName} · {ARC_TAGLINE}
        </Text>
        <Text dimColor>{provider === "ollama" ? "local · free" : `cloud · ${provider}`}</Text>
      </Box>
    </Box>
  );
}

export function Logo({ state = "idle", frame = 0 }: { state?: ReactorState; frame?: number }) {
  return (
    <Box flexDirection="column">
      {reactorArt(state, frame).map((line, index) => (
        <Text key={index} color={STATE_COLOR[state]}>
          {line}
        </Text>
      ))}
      <Text bold color="cyan">
        {" "}
        {ARC_WORDMARK}
      </Text>
      <Text dimColor>
        {" "}
        {ARC_TAGLINE}
      </Text>
    </Box>
  );
}
