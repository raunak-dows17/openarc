import { Box, Text, useInput } from "ink";
import { useEffect, useState } from "react";
import type { CreatorProfile } from "../../../domain/entities";
import type { OpenArc } from "../../../composition/container";
import { useTheme } from "../theme";

export function StudioView({
  container,
  active,
  height,
  notify,
  onNew,
}: {
  container: OpenArc;
  active: boolean;
  height: number;
  notify: (text: string, tone?: "info" | "success" | "warning" | "danger") => void;
  onNew: () => void;
}) {
  const { theme } = useTheme();
  const [profiles, setProfiles] = useState<CreatorProfile[]>([]);
  const [activeId, setActiveId] = useState<string | undefined>();
  const [index, setIndex] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void container.creatorProfiles
      .overview()
      .then((overview) => {
        if (cancelled) return;
        setProfiles(overview.profiles);
        setActiveId(overview.active?.id);
        setIndex((current) => Math.min(current, Math.max(0, overview.profiles.length - 1)));
      })
      .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"));
    return () => {
      cancelled = true;
    };
  }, [container, refresh, notify]);

  const selected = profiles[index];
  const reload = () => setRefresh((value) => value + 1);

  useInput(
    (input, key) => {
      if (confirm) return;
      if (key.upArrow || input === "k") {
        setIndex((value) => Math.max(0, value - 1));
        return;
      }
      if (key.downArrow || input === "j") {
        setIndex((value) => Math.min(Math.max(0, profiles.length - 1), value + 1));
        return;
      }
      if (input === "n") {
        onNew();
        return;
      }
      if (key.return && selected) {
        void container.creatorProfiles
          .use(selected.id)
          .then(() => {
            reload();
            notify(`Studio now uses “${selected.name}”`, "success");
          })
          .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"));
        return;
      }
      if (input === "d" && selected) {
        setConfirm(true);
        return;
      }
      if (input === "R") reload();
    },
    { isActive: active && !confirm },
  );

  useInput(
    (input) => {
      if (input === "y" && selected) {
        void container.creatorProfiles
          .remove(selected.id)
          .then(() => {
            setConfirm(false);
            reload();
            notify(`removed “${selected.name}”`, "success");
          })
          .catch((error) => {
            setConfirm(false);
            notify(error instanceof Error ? error.message : String(error), "danger");
          });
      } else {
        setConfirm(false);
      }
    },
    { isActive: active && confirm },
  );

  return (
    <Box flexDirection="column" width="100%" height={height}>
      <Box justifyContent="space-between">
        <Text bold color={theme.accent}>
          Studio
        </Text>
        <Text dimColor>{`${profiles.length} profile${profiles.length === 1 ? "" : "s"} · ↑↓ select · n new`}</Text>
      </Box>

      <Box flexDirection="column" marginTop={1}>
        {profiles.length === 0 ? (
          <Text dimColor>No creator profile yet. Press n to run the setup wizard.</Text>
        ) : (
          profiles.map((profile, position) => {
            const chosen = position === index;
            return (
              <Box key={profile.id} justifyContent="space-between">
                <Text
                  color={chosen ? "black" : theme.text}
                  backgroundColor={chosen ? theme.selection : undefined}
                >
                  {`${chosen ? "›" : " "} ${profile.id === activeId ? "●" : "○"} ${profile.name}`}
                </Text>
                <Text dimColor>{profile.niche || "niche not set"}</Text>
              </Box>
            );
          })
        )}
      </Box>

      {confirm && selected ? (
        <Box borderStyle="round" borderColor={theme.danger} paddingX={1} marginTop={1}>
          <Text color={theme.danger}>{`remove “${selected.name}”? y confirm · any other key cancels`}</Text>
        </Box>
      ) : null}

      {selected ? (
        <Box flexDirection="column" marginTop={1} flexGrow={1}>
          <Text bold color={theme.accent}>{`${selected.name}${selected.id === activeId ? " · active" : ""}`}</Text>
          <Text dimColor>{`niche       ${selected.niche || "—"}`}</Text>
          <Text dimColor>{`audience    ${selected.audience || "—"}`}</Text>
          <Text dimColor>{`platforms   ${selected.platforms.join(", ") || "—"}`}</Text>
          <Text dimColor>{`formats     ${selected.formats.join(", ") || "—"}`}</Text>
          <Text dimColor>{`duration    ${selected.durationPolicy || "—"}`}</Text>
          <Text dimColor>{`language    ${selected.language || "—"} · ${selected.scriptStyle || "—"}`}</Text>
          <Text dimColor>{`tone        ${selected.tone || "—"}`}</Text>
          <Text dimColor>{`visual      ${selected.visualStyle || "—"}`}</Text>
          <Text dimColor>{`editor      ${selected.editor || "—"}`}</Text>
          <Text dimColor>{`competitors ${selected.competitors.join(", ") || "—"}`}</Text>
          {selected.notes ? <Text dimColor>{`notes       ${selected.notes}`}</Text> : null}
          <Text dimColor>{"enter use · d remove · n new · R refresh"}</Text>
        </Box>
      ) : null}
    </Box>
  );
}
