import { Box, Text, useInput } from "ink";
import TextInput from "ink-text-input";
import { useEffect, useState } from "react";
import type { KnowledgeEntry, Memory } from "../../../domain/entities";
import type { OpenArc } from "../../../composition/container";
import { useTheme } from "../theme";
import { age, bar } from "../text/charts";
import { truncate } from "../text/width";

type Tab = "memories" | "knowledge";

function kindColor(kind: string): "cyan" | "green" | "yellow" | "magenta" | "blue" | "red" {
  switch (kind) {
    case "fact":
      return "green";
    case "preference":
      return "magenta";
    case "procedure":
      return "yellow";
    case "insight":
      return "blue";
    case "error":
      return "red";
    default:
      return "cyan";
  }
}

export function MemoryView({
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
  const [tab, setTab] = useState<Tab>("memories");
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [draft, setDraft] = useState("");
  const [memories, setMemories] = useState<Memory[]>([]);
  const [knowledge, setKnowledge] = useState<KnowledgeEntry[]>([]);
  const [index, setIndex] = useState(0);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        if (tab === "memories") {
          const rows = query
            ? await container.memory.searchByText(query, 80)
            : await container.memory.list(80);
          if (!cancelled) setMemories(rows);
        } else {
          const rows = query
            ? (await container.knowledge.search(query, null, 80)).map((hit) => hit.entry)
            : await container.knowledge.list(80);
          if (!cancelled) setKnowledge(rows);
        }
      } catch (error) {
        if (!cancelled) notify(error instanceof Error ? error.message : String(error), "danger");
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [container, tab, query, refresh, notify]);

  const rows = tab === "memories" ? memories : knowledge;
  const selected = rows[index];

  useInput(
    (input, key) => {
      if (searching) return;
      if (key.upArrow || input === "k") {
        setIndex((value) => Math.max(0, value - 1));
        return;
      }
      if (key.downArrow || input === "j") {
        setIndex((value) => Math.min(Math.max(0, rows.length - 1), value + 1));
        return;
      }
      if (key.leftArrow || key.rightArrow) {
        setTab((current) => (current === "memories" ? "knowledge" : "memories"));
        setIndex(0);
        return;
      }
      if (input === "/") {
        setDraft(query);
        setSearching(true);
        return;
      }
      if (input === "x" && tab === "memories" && selected) {
        void container.memory
          .delete(selected.id)
          .then(() => {
            setRefresh((value) => value + 1);
            notify("memory forgotten", "success");
          })
          .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"));
        return;
      }
      if (input === "R") {
        setRefresh((value) => value + 1);
      }
    },
    { isActive: active && !searching },
  );

  useInput(
    (_input, key) => {
      if (key.escape) {
        setSearching(false);
        setDraft(query);
      }
    },
    { isActive: active && searching },
  );

  const listHeight = Math.max(4, Math.min(14, Math.floor(height * 0.55)));

  return (
    <Box flexDirection="column" width="100%" height={height}>
      <Box justifyContent="space-between">
        <Text bold color={theme.accent}>
          {`Memory  ${tab === "memories" ? "▸ Memories" : "  Memories"}  ${tab === "knowledge" ? "▸ Knowledge" : "  Knowledge"}`}
        </Text>
        <Text dimColor>{`${rows.length} rows · ←→ switch · / search`}</Text>
      </Box>

      <Box marginTop={1}>
        {searching ? (
          <Box borderStyle="round" borderColor={theme.accent} paddingX={1} flexGrow={1}>
            <Text color={theme.accent}>{"⌕ "}</Text>
            <TextInput
              value={draft}
              onChange={setDraft}
              onSubmit={(value) => {
                setQuery(value.trim());
                setSearching(false);
                setIndex(0);
              }}
              placeholder="search memory…"
            />
          </Box>
        ) : (
          <Text dimColor>{query ? `⌕ ${query}` : "⌕ no filter — press / to search"}</Text>
        )}
      </Box>

      <Box flexDirection="column" marginTop={1} height={listHeight}>
        {rows.length === 0 ? (
          <Text dimColor>{query ? "No matches." : "Nothing stored yet. Conversations and feedback fill this over time."}</Text>
        ) : (
          rows.slice(0, listHeight).map((row, position) => {
            const chosen = position === index;
            if (tab === "memories") {
              const memory = row as Memory;
              return (
                <Box key={memory.id} justifyContent="space-between">
                  <Text
                    color={chosen ? "black" : theme.text}
                    backgroundColor={chosen ? theme.selection : undefined}
                  >
                    {`${chosen ? "›" : " "} ${memory.kind.padEnd(10)} ${truncate(memory.content.replace(/\s+/g, " "), 64)}`}
                  </Text>
                  <Text dimColor>{`${bar(memory.confidence, 1, 5)} ${age(memory.createdAt)}`}</Text>
                </Box>
              );
            }
            const entry = row as KnowledgeEntry;
            return (
              <Box key={entry.id} justifyContent="space-between">
                <Text
                  color={chosen ? "black" : theme.text}
                  backgroundColor={chosen ? theme.selection : undefined}
                >
                  {`${chosen ? "›" : " "} ${entry.kind.padEnd(10)} ${truncate(entry.claim.replace(/\s+/g, " "), 64)}`}
                </Text>
                <Text dimColor>{`${bar(entry.confidence, 1, 5)} ${age(entry.verifiedAt)}`}</Text>
              </Box>
            );
          })
        )}
      </Box>

      {selected ? (
        <Box flexDirection="column" marginTop={1} flexGrow={1}>
          {tab === "memories" ? (
            <>
              <Text bold color={kindColor((selected as Memory).kind)}>
                {`${(selected as Memory).kind} · ${(selected as Memory).id.slice(0, 8)}`}
              </Text>
              <Text>{(selected as Memory).content}</Text>
              <Text dimColor>
                {`confidence ${((selected as Memory).confidence * 100).toFixed(0)}% · importance ${((selected as Memory).importance * 100).toFixed(0)}% · used ${(selected as Memory).useCount}×`}
              </Text>
              {(selected as Memory).sourceUrl ? (
                <Text dimColor>{`source ${(selected as Memory).sourceUrl}`}</Text>
              ) : null}
              <Text dimColor>{"x forget · / search · ←→ switch tab"}</Text>
            </>
          ) : (
            <>
              <Text bold color={kindColor((selected as KnowledgeEntry).kind)}>
                {`${(selected as KnowledgeEntry).kind} · confidence ${((selected as KnowledgeEntry).confidence * 100).toFixed(0)}%`}
              </Text>
              <Text>{(selected as KnowledgeEntry).claim}</Text>
              <Text dimColor>
                {`verified ${age((selected as KnowledgeEntry).verifiedAt)} ago · ttl ${Math.round((selected as KnowledgeEntry).ttlSeconds / 60)}m · used ${(selected as KnowledgeEntry).useCount}×`}
              </Text>
              {(selected as KnowledgeEntry).sourceUrl ? (
                <Text dimColor>{`${(selected as KnowledgeEntry).sourceTitle ?? "source"}: ${(selected as KnowledgeEntry).sourceUrl}`}</Text>
              ) : null}
              <Text dimColor>{"/ search · ←→ switch tab"}</Text>
            </>
          )}
        </Box>
      ) : null}
    </Box>
  );
}
