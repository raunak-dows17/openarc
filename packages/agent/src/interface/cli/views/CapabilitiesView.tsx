import { Box, Text, useInput } from "ink";
import { useEffect, useState } from "react";
import type { AuthoredTool, Skill } from "../../../domain/entities";
import type { OpenArc } from "../../../composition/container";
import { useTheme } from "../theme";
import { truncate } from "../text/width";

type Tab = "skills" | "tools";

export function CapabilitiesView({
  container,
  active,
  height,
  notify,
}: {
  container: OpenArc;
  active: boolean;
  height: number;
  notify: (text: string, tone?: "info" | "success" | "warning" | "danger") => void;
}) {
  const { theme } = useTheme();
  const [tab, setTab] = useState<Tab>("skills");
  const [skills, setSkills] = useState<Skill[]>([]);
  const [tools, setTools] = useState<AuthoredTool[]>([]);
  const [index, setIndex] = useState(0);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([container.authoring.listSkills(), container.authoring.listTools()])
      .then(([skillRows, toolRows]) => {
        if (cancelled) return;
        const order = (entry: { status: string }) => (entry.status === "pending" ? 0 : 1);
        setSkills([...skillRows].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name)));
        setTools([...toolRows].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name)));
      })
      .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"));
    return () => {
      cancelled = true;
    };
  }, [container, refresh, notify]);

  const rows = tab === "skills" ? skills : tools;
  const selected = rows[index];

  const reload = () => setRefresh((value) => value + 1);

  useInput(
    (input, key) => {
      if (key.upArrow || input === "k") {
        setIndex((value) => Math.max(0, value - 1));
        return;
      }
      if (key.downArrow || input === "j") {
        setIndex((value) => Math.min(Math.max(0, rows.length - 1), value + 1));
        return;
      }
      if (key.leftArrow || key.rightArrow) {
        setTab((current) => (current === "skills" ? "tools" : "skills"));
        setIndex(0);
        return;
      }
      if (!selected) return;

      if (input === "a" && selected.status === "pending") {
        const action = tab === "skills" ? container.authoring.approveSkill(selected.name) : container.authoring.approveTool(selected.name);
        void action
          .then(async () => {
            if (tab === "tools") await container.refreshAuthoredTools();
            reload();
            notify(`approved “${selected.name}”`, "success");
          })
          .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"));
        return;
      }
      if (input === "x" && selected.status === "pending") {
        const action = tab === "skills" ? container.authoring.rejectSkill(selected.name) : container.authoring.rejectTool(selected.name);
        void action
          .then(() => {
            reload();
            notify(`rejected “${selected.name}”`, "warning");
          })
          .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"));
        return;
      }
      if (input === " ") {
        const enabled = "enabled" in selected ? selected.enabled : true;
        const action =
          tab === "skills"
            ? container.authoring.setSkillEnabled(selected.name, !enabled)
            : container.authoring.setToolEnabled(selected.name, !enabled);
        void action
          .then(async () => {
            if (tab === "tools") await container.refreshAuthoredTools();
            reload();
            notify(`${selected.name} ${enabled ? "disabled" : "enabled"}`, "success");
          })
          .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"));
        return;
      }
      if (input === "R") reload();
    },
    { isActive: active },
  );

  const pending = skills.filter((skill) => skill.status === "pending").length + tools.filter((tool) => tool.status === "pending").length;
  const listHeight = Math.max(3, Math.min(10, rows.length || 6));

  return (
    <Box flexDirection="column" width="100%" height={height}>
      <Box justifyContent="space-between">
        <Text bold color={theme.accent}>
          {`Capabilities  ${tab === "skills" ? "▸ Skills" : "  Skills"}  ${tab === "tools" ? "▸ Tools" : "  Tools"}`}
        </Text>
        <Text dimColor>{`${pending} pending · ←→ switch · R refresh`}</Text>
      </Box>

      <Box flexDirection="column" marginTop={1} height={listHeight}>
        {rows.length === 0 ? (
          <Text dimColor>{`No ${tab} yet. Ask the agent to propose one, or press /author in chat.`}</Text>
        ) : (
          rows.slice(0, listHeight).map((row, position) => {
            const chosen = position === index;
            const status = row.status === "pending" ? "pending" : row.enabled ? "on" : "off";
            const color = row.status === "pending" ? theme.warning : row.enabled ? theme.success : theme.muted;
            return (
              <Box key={row.name} justifyContent="space-between">
                <Text
                  color={chosen ? "black" : theme.text}
                  backgroundColor={chosen ? theme.selection : undefined}
                >
                  {`${chosen ? "›" : " "} ${row.name.padEnd(24)} ${truncate(row.description, 52)}`}
                </Text>
                <Text color={color}>{` ${status}`}</Text>
              </Box>
            );
          })
        )}
      </Box>

      {selected ? (
        <Box flexDirection="column" marginTop={1} flexGrow={1}>
          <Text bold color={theme.accent}>
            {`${selected.name} · ${selected.status}${selected.status === "active" ? (selected.enabled ? " · enabled" : " · disabled") : ""}`}
          </Text>
          <Text>{selected.description}</Text>
          {tab === "skills" ? (
            <Text dimColor>{truncate((selected as Skill).content.replace(/\s+/g, " "), 220)}</Text>
          ) : (
            <Text dimColor>
              {`kind ${(selected as AuthoredTool).spec.kind} · permissions ${(selected as AuthoredTool).permissions.join(", ") || "none"}`}
            </Text>
          )}
          <Text dimColor>
            {selected.status === "pending"
              ? "a approve · x reject"
              : "space enable/disable · R refresh"}
          </Text>
        </Box>
      ) : null}
    </Box>
  );
}
