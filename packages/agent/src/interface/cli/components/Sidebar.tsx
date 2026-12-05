import { Box, Text } from "ink";
import { useTheme } from "../theme";
import { gauge } from "../text/charts";
import { VIEWS, type FocusTarget, type ViewId } from "../router";

export interface SidebarMetrics {
  used: number;
  numCtx: number;
  memories: number;
  knowledge: number;
  fresh: number;
  sources: number;
  tokensPerSecond?: number;
}

export interface Attention {
  approval: boolean;
  pendingCapabilities: number;
  failedJobs: number;
}

export function Sidebar({
  view,
  focus,
  index,
  metrics,
  attention,
  width,
  height,
}: {
  view: ViewId;
  focus: FocusTarget;
  index: number;
  metrics: SidebarMetrics;
  attention: Attention;
  width: number;
  height: number;
}) {
  const { theme } = useTheme();
  const active = focus === "sidebar";
  const narrow = width < 30;
  const roomy = height >= 17;
  const spacious = height >= 21;

  return (
    <Box
      flexDirection="column"
      width={width}
      height={height}
      borderStyle="round"
      borderColor={active ? theme.accent : theme.border}
      paddingX={1}
    >
      <Text bold color={active ? theme.accent : theme.muted}>
        {active ? "WORKSPACE · keys" : "WORKSPACE"}
      </Text>
      {VIEWS.map((entry, position) => {
        const selected = entry.id === view;
        const highlighted = active && position === index;
        return (
          <Box key={entry.id}>
            <Text
              color={highlighted ? "black" : selected ? theme.accent : theme.muted}
              backgroundColor={highlighted ? theme.selection : undefined}
            >
              {`${highlighted ? "›" : " "} ${narrow ? "" : `${position + 1} `}${entry.glyph} ${narrow ? entry.glyph : entry.label.padEnd(12)}`}
            </Text>
          </Box>
        );
      })}

      {roomy ? (
        <Box marginTop={1} flexDirection="column">
          <Text bold color={theme.muted}>
            SYSTEM
          </Text>
          <Text dimColor>
            ctx <Text color={theme.accent}>{gauge(metrics.used, metrics.numCtx, narrow ? 5 : 8)}</Text>
          </Text>
          {!narrow ? (
            <Text dimColor>{`${metrics.used}/${metrics.numCtx} tokens`}</Text>
          ) : null}
          <Text dimColor>
            mem <Text color={theme.text}>{metrics.memories}</Text>
            {narrow ? "" : ` · kn ${metrics.knowledge}`}
          </Text>
          {!narrow ? (
            <Text dimColor>{`fresh ${metrics.fresh}/${metrics.knowledge} · src ${metrics.sources}`}</Text>
          ) : null}
          {metrics.tokensPerSecond ? (
            <Text dimColor>
              speed <Text color={theme.success}>{metrics.tokensPerSecond.toFixed(1)} tok/s</Text>
            </Text>
          ) : null}
        </Box>
      ) : null}

      <Box marginTop={spacious ? 1 : 0} flexDirection="column">
        {spacious ? (
          <Text bold color={theme.muted}>
            ATTENTION
          </Text>
        ) : null}
        {attention.approval ? <Text color={theme.warning}>! approval waiting</Text> : null}
        {attention.pendingCapabilities > 0 ? (
          <Text color={theme.warning}>{`! ${attention.pendingCapabilities} draft${attention.pendingCapabilities === 1 ? "" : "s"}`}</Text>
        ) : null}
        {attention.failedJobs > 0 ? (
          <Text color={theme.danger}>{`! ${attention.failedJobs} job failure${attention.failedJobs === 1 ? "" : "s"}`}</Text>
        ) : null}
        {spacious && !attention.approval && attention.pendingCapabilities === 0 && attention.failedJobs === 0 ? (
          <Text dimColor>{narrow ? "·" : "all clear"}</Text>
        ) : null}
      </Box>

      {spacious ? (
        <Box marginTop={1}>
          <Text dimColor>{active ? "↑↓ select · enter open" : "tab to focus"}</Text>
        </Box>
      ) : null}
    </Box>
  );
}
