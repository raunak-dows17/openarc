import { Box, Text } from "ink";
import { ARC_WORDMARK, reactorGlyph, reactorStateLabel, type ReactorState } from "../brand";
import { useTheme } from "../theme";
import { gauge } from "../text/charts";
import type { ViewId } from "../router";

const VIEW_LABEL: Record<ViewId, string> = {
  chat: "Chat",
  sessions: "Sessions",
  memory: "Memory",
  jobs: "Jobs",
  capabilities: "Capabilities",
  studio: "Studio",
  stats: "Stats",
};

export function Header({
  agentName,
  view,
  sessionId,
  provider,
  modelName,
  state,
  frame,
  used,
  numCtx,
  width,
}: {
  agentName: string;
  view: ViewId;
  sessionId: string;
  provider: string;
  modelName: string;
  state: ReactorState;
  frame: number;
  used: number;
  numCtx: number;
  width: number;
}) {
  const { theme } = useTheme();
  const stateColor =
    state === "error" ? theme.danger : state === "waiting" || state === "tool" ? theme.warning : theme.accent;
  const compact = width < 92;
  const ctxWidth = width < 120 ? 6 : 8;

  return (
    <Box
      borderStyle="round"
      borderColor={theme.border}
      paddingX={1}
      flexDirection="column"
    >
      <Box justifyContent="space-between">
        <Box>
          <Text color={stateColor} bold>
            {reactorGlyph(state)}
          </Text>
          <Text bold color={theme.accent}>
            {" OPENARC"}
          </Text>
          <Text dimColor>{`  ${VIEW_LABEL[view]}`}</Text>
          {!compact ? <Text dimColor>{`  ·  ${sessionId.slice(0, 8)}`}</Text> : null}
        </Box>
        <Box>
          <Text dimColor>{provider}</Text>
          <Text>{` · ${modelName || "no model"}`}</Text>
          <Text color={stateColor}>{`  ● ${reactorStateLabel(state)}`}</Text>
        </Box>
      </Box>
      {!compact ? (
        <Box justifyContent="space-between">
          <Text dimColor>
            {`${agentName} · ${ARC_WORDMARK}`}
          </Text>
          <Text dimColor>
            {`ctx ${gauge(used, numCtx, ctxWidth)} ${used > 0 ? `${used}` : "—"}/${numCtx}`}
          </Text>
        </Box>
      ) : null}
    </Box>
  );
}
