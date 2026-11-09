import { Box, Text } from "ink";
import { reactorGlyph, reactorStateLabel, type ReactorState } from "../brand";

function compactNumber(value: number): string {
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  return String(value);
}

function duration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function StatusBar({
  state,
  modelName,
  numCtx,
  used,
  grounding,
  sourceCount,
  status,
  elapsedMs,
  tokensPerSecond,
}: {
  state: ReactorState;
  modelName: string;
  numCtx: number;
  used: number;
  grounding: boolean;
  sourceCount: number;
  status: string;
  elapsedMs: number;
  tokensPerSecond?: number;
}) {
  const context = `${used > 0 ? compactNumber(used) : "—"}/${compactNumber(numCtx)} ctx`;
  const speed = tokensPerSecond ? `${tokensPerSecond.toFixed(1)} tok/s` : undefined;
  const busy = state === "thinking" || state === "tool" || state === "waiting";

  return (
    <Box flexDirection="column" marginTop={1}>
      <Text>
        <Text color={state === "error" ? "red" : "green"}>{reactorGlyph(state)}</Text>
        <Text dimColor>{` ${reactorStateLabel(state)}  ·  `}</Text>
        <Text>{modelName || "no model"}</Text>
        <Text dimColor>{`  ·  ${context}  ·  grounding ${grounding ? "on" : "off"}`}</Text>
        {sourceCount > 0 ? <Text dimColor>{`  ·  ${sourceCount} source${sourceCount === 1 ? "" : "s"}`}</Text> : null}
        {speed ? <Text dimColor>{`  ·  ${speed}`}</Text> : null}
      </Text>
      {busy && status ? (
        <Text color="yellow">
          {"  … "}
          {status}
          {elapsedMs > 0 ? <Text dimColor>{`  ${duration(elapsedMs)}`}</Text> : null}
        </Text>
      ) : null}
    </Box>
  );
}
