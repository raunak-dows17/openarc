import { Box, Text, useInput } from "ink";
import TextInput from "ink-text-input";
import { useEffect, useState } from "react";
import type { Message, SessionSummary } from "../../../domain/entities";
import type { OpenArc } from "../../../composition/container";
import { useTheme } from "../theme";
import { age } from "../text/charts";
import { truncate } from "../text/width";

function stamp(value: Date): string {
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(
    value.getHours(),
  )}:${pad(value.getMinutes())}`;
}

export function SessionsView({
  container,
  active,
  height,
  onResume,
  onNew,
  notify,
}: {
  container: OpenArc;
  active: boolean;
  height: number;
  onResume: (sessionId: string, messages: Message[]) => void;
  onNew: () => void;
  notify: (text: string, tone?: "info" | "success" | "warning" | "danger") => void;
}) {
  const { theme } = useTheme();
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [index, setIndex] = useState(0);
  const [preview, setPreview] = useState<Message[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void container.sessionBrowser
      .list(60)
      .then((rows) => {
        if (cancelled) return;
        setSessions(rows);
        setIndex((current) => Math.min(current, Math.max(0, rows.length - 1)));
      })
      .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"))
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [container, refresh, notify]);

  const selected = sessions[index];

  useEffect(() => {
    let cancelled = false;
    if (!selected) {
      setPreview([]);
      return;
    }
    void container.sessionBrowser
      .preview(selected.id, 6)
      .then((messages) => {
        if (!cancelled) setPreview(messages);
      })
      .catch(() => {
        if (!cancelled) setPreview([]);
      });
    return () => {
      cancelled = true;
    };
  }, [container, selected]);

  useInput(
    (input, key) => {
      if (editing || confirmDelete) return;
      if (key.upArrow || input === "k") {
        setIndex((value) => Math.max(0, value - 1));
        return;
      }
      if (key.downArrow || input === "j") {
        setIndex((value) => Math.min(Math.max(0, sessions.length - 1), value + 1));
        return;
      }
      if (input === "n") {
        onNew();
        return;
      }
      if (input === "r" && selected) {
        setDraft(selected.title ?? "");
        setEditing(true);
        return;
      }
      if (input === "d" && selected) {
        setConfirmDelete(true);
        return;
      }
      if (key.return && selected) {
        void container.sessionBrowser
          .messages(selected.id)
          .then((messages) => onResume(selected.id, messages))
          .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"));
        return;
      }
      if (input === "e" && selected) {
        void container.sessionBrowser
          .export(selected.id)
          .then((path) => notify(`exported to ${path}`, "success"))
          .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"));
        return;
      }
      if (input === "R") {
        setRefresh((value) => value + 1);
      }
    },
    { isActive: active && !editing && !confirmDelete },
  );

  useInput(
    (input) => {
      if (input === "y" && selected) {
        void container.sessionBrowser
          .remove(selected.id)
          .then(() => {
            setConfirmDelete(false);
            setRefresh((value) => value + 1);
            notify("session deleted", "success");
          })
          .catch((error) => {
            setConfirmDelete(false);
            notify(error instanceof Error ? error.message : String(error), "danger");
          });
      } else {
        setConfirmDelete(false);
      }
    },
    { isActive: active && confirmDelete },
  );

  const listHeight = Math.max(3, Math.min(12, Math.floor(height * 0.45)));

  return (
    <Box flexDirection="column" width="100%" height={height}>
      <Box justifyContent="space-between">
        <Text bold color={theme.accent}>
          Sessions
        </Text>
        <Text dimColor>
          {loading ? "loading…" : `${sessions.length} recent · ↑↓ select · R refresh`}
        </Text>
      </Box>

      {editing && selected ? (
        <Box borderStyle="round" borderColor={theme.accent} paddingX={1} flexDirection="column">
          <Text dimColor>{`rename ${selected.id.slice(0, 8)} · enter save · esc cancel`}</Text>
          <Box>
            <Text color={theme.accent}>{"❯ "}</Text>
            <TextInput
              value={draft}
              onChange={setDraft}
              onSubmit={(value) => {
                void container.sessionBrowser
                  .rename(selected.id, value)
                  .then(() => {
                    setEditing(false);
                    setRefresh((current) => current + 1);
                    notify("session renamed", "success");
                  })
                  .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"));
              }}
            />
          </Box>
        </Box>
      ) : null}

      {confirmDelete && selected ? (
        <Box borderStyle="round" borderColor={theme.danger} paddingX={1}>
          <Text color={theme.danger}>
            {`delete “${selected.title ?? selected.id.slice(0, 8)}”? y confirm · any other key cancels`}
          </Text>
        </Box>
      ) : null}

      <Box flexDirection="column" marginTop={1} height={listHeight}>
        {sessions.length === 0 && !loading ? (
          <Text dimColor>No sessions yet. Press n to start one.</Text>
        ) : (
          sessions.slice(0, listHeight).map((session, position) => {
            const chosen = position === index;
            return (
              <Box key={session.id} justifyContent="space-between">
                <Text
                  color={chosen ? "black" : theme.text}
                  backgroundColor={chosen ? theme.selection : undefined}
                >
                  {`${chosen ? "›" : " "} ${(session.title ?? `Session ${session.id.slice(0, 8)}`).slice(0, 46).padEnd(46)}`}
                </Text>
                <Text dimColor>
                  {`${String(session.messageCount).padStart(3)} msg · ${age(session.updatedAt)}`}
                </Text>
              </Box>
            );
          })
        )}
      </Box>

      {selected ? (
        <Box flexDirection="column" marginTop={1} flexGrow={1}>
          <Text dimColor>{`${selected.id} · created ${stamp(selected.createdAt)}`}</Text>
          {preview.length === 0 ? (
            <Text dimColor>No messages in this session.</Text>
          ) : (
            preview.map((message) => (
              <Box key={message.id} flexDirection="column">
                <Text dimColor>{`${message.role === "user" ? "you" : message.role} · ${stamp(message.createdAt)}`}</Text>
                <Text>{truncate(message.content.replace(/\s+/g, " "), 140)}</Text>
              </Box>
            ))
          )}
          <Text dimColor>{"enter resume · r rename · e export · d delete · n new"}</Text>
        </Box>
      ) : null}
    </Box>
  );
}
