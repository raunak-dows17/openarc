import { Box, Text } from "ink";
import { useTheme } from "../theme";
import { truncate } from "../text/width";
import type { FocusTarget, Toast, ViewId } from "../router";

const VIEW_HINTS: Record<ViewId, string> = {
  chat: "PgUp/PgDn scroll · g good · b bad · t tools · 1-9 source",
  sessions: "↑↓ select · enter resume · n new · r rename · e export · d delete",
  memory: "↑↓ select · / search · tab switch · x forget",
  jobs: "↑↓ select · space toggle · r run · l runs · a add",
  capabilities: "↑↓ select · tab switch · a approve · x reject · space toggle",
  studio: "↑↓ select · enter use · n new profile · d remove",
  stats: "r refresh · no other keys needed",
};

export function Footer({
  view,
  focus,
  busy,
  status,
  toasts,
  width,
}: {
  view: ViewId;
  focus: FocusTarget;
  busy: boolean;
  status: string;
  toasts: Toast[];
  width: number;
}) {
  const { theme } = useTheme();
  const focusLabel = focus === "composer" ? "composer" : focus === "content" ? "view" : "sidebar";
  const toast = toasts[toasts.length - 1];

  return (
    <Box flexDirection="column">
      {toast ? (
        <Box paddingX={1}>
          <Text
            color={
              toast.tone === "danger"
                ? theme.danger
                : toast.tone === "warning"
                  ? theme.warning
                  : toast.tone === "success"
                    ? theme.success
                    : theme.accent
            }
          >
            {`● ${toast.text}`}
          </Text>
        </Box>
      ) : null}
      <Box justifyContent="space-between" paddingX={1}>
        <Text dimColor>{truncate(busy && status ? `… ${status}` : VIEW_HINTS[view], Math.max(18, width - (width >= 96 ? 40 : 2)))}</Text>
        {width >= 96 ? (
          <Text dimColor>
            {`${focusLabel} · tab focus · ctrl+k palette · ? help`}
          </Text>
        ) : null}
      </Box>
    </Box>
  );
}
