import { Box, Text, useInput } from "ink";
import { useEffect, useState } from "react";
import type { ModelStat } from "../../../domain/entities";
import type { OpenArc } from "../../../composition/container";
import { useTheme } from "../theme";
import { bar, gauge, percent, sparkline } from "../text/charts";

interface Snapshot {
  feedback: { good: number; bad: number; unrated: number };
  models: ModelStat[];
  memories: { count: number; byKind: Record<string, number> };
  knowledge: { count: number; fresh: number; stale: number };
  pending: number;
  jobs: { total: number; enabled: number; failing: number };
}

export function StatsView({
  container,
  active,
  height,
  speedHistory,
  ctxHistory,
  turns,
  notify,
}: {
  container: OpenArc;
  active: boolean;
  height: number;
  speedHistory: number[];
  ctxHistory: number[];
  turns: number;
  notify: (text: string, tone?: "info" | "success" | "warning" | "danger") => void;
}) {
  const { theme } = useTheme();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      container.learning.feedbackStats(),
      container.learning.modelStats(),
      container.memory.stats(),
      container.knowledge.stats(),
      container.authoring.pendingCount(),
      container.jobs.list(),
    ])
      .then(([feedback, models, memories, knowledge, pending, jobs]) => {
        if (cancelled) return;
        setSnapshot({
          feedback,
          models,
          memories,
          knowledge,
          pending,
          jobs: {
            total: jobs.length,
            enabled: jobs.filter((job) => job.enabled).length,
            failing: jobs.filter((job) => job.lastStatus === "error").length,
          },
        });
      })
      .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"));
    return () => {
      cancelled = true;
    };
  }, [container, refresh, notify]);

  useInput(
    (input) => {
      if (input === "r" || input === "R") setRefresh((value) => value + 1);
    },
    { isActive: active },
  );

  if (!snapshot) {
    return (
      <Box flexDirection="column" width="100%" height={height}>
        <Text bold color={theme.accent}>
          Stats
        </Text>
        <Text dimColor>loading…</Text>
      </Box>
    );
  }

  const rated = snapshot.feedback.good + snapshot.feedback.bad;
  const winRate = rated > 0 ? snapshot.feedback.good / rated : 0;
  const maxKind = Math.max(1, ...Object.values(snapshot.memories.byKind));
  const recentCtx = ctxHistory.slice(-20);

  return (
    <Box flexDirection="column" width="100%" height={height}>
      <Box justifyContent="space-between">
        <Text bold color={theme.accent}>
          Stats
        </Text>
        <Text dimColor>{`r refresh · ${turns} turn${turns === 1 ? "" : "s"} this session`}</Text>
      </Box>

      <Box marginTop={1} flexDirection="column">
        <Text bold color={theme.muted}>LEARNING</Text>
        <Text>
          {`good ${snapshot.feedback.good} · bad ${snapshot.feedback.bad} · unrated ${snapshot.feedback.unrated}`}
        </Text>
        <Text dimColor>
          {`win rate ${bar(winRate, 1, 18)} ${percent(snapshot.feedback.good, Math.max(1, rated))}`}
        </Text>
      </Box>

      <Box marginTop={1} flexDirection="column">
        <Text bold color={theme.muted}>MODELS</Text>
        {snapshot.models.length === 0 ? (
          <Text dimColor>No rated turns yet.</Text>
        ) : (
          snapshot.models.slice(0, 4).map((model) => (
            <Text key={model.model} dimColor>
              {`${model.model.padEnd(20)} ${bar(model.wins, Math.max(1, model.tasks), 10)} ${model.wins}/${model.tasks} wins`}
            </Text>
          ))
        )}
      </Box>

      <Box marginTop={1} flexDirection="column">
        <Text bold color={theme.muted}>MEMORY</Text>
        <Text dimColor>{`${snapshot.memories.count} memories · ${snapshot.knowledge.count} knowledge (${snapshot.knowledge.fresh} fresh, ${snapshot.knowledge.stale} stale)`}</Text>
        {Object.entries(snapshot.memories.byKind)
          .filter(([, count]) => count > 0)
          .map(([kind, count]) => (
            <Text key={kind} dimColor>
              {`${kind.padEnd(12)} ${bar(count, maxKind, 12)} ${count}`}
            </Text>
          ))}
      </Box>

      <Box marginTop={1} flexDirection="column">
        <Text bold color={theme.muted}>LIVE</Text>
        <Text dimColor>
          {`speed  ${speedHistory.length > 0 ? sparkline(speedHistory, 24) : "—"}${speedHistory.length > 0 ? `  ${(speedHistory[speedHistory.length - 1] ?? 0).toFixed(1)} tok/s` : ""}`}
        </Text>
        <Text dimColor>
          {`ctx    ${recentCtx.length > 0 ? sparkline(recentCtx, 24) : "—"}  ${recentCtx.length > 0 ? `${Math.round((recentCtx[recentCtx.length - 1] ?? 0) * 100)}%` : ""}`}
        </Text>
        <Text dimColor>
          {`jobs   ${snapshot.jobs.enabled}/${snapshot.jobs.total} enabled${snapshot.jobs.failing > 0 ? ` · ${snapshot.jobs.failing} failing` : ""} · drafts ${snapshot.pending}`}
        </Text>
      </Box>

      <Box marginTop={1} flexDirection="column">
        <Text bold color={theme.muted}>CAPACITY</Text>
        <Text dimColor>{`context ${gauge(container.plan.numCtx - (recentCtx.length > 0 ? Math.round((recentCtx[recentCtx.length - 1] ?? 0) * container.plan.numCtx) : 0), container.plan.numCtx, 18)} ${container.plan.numCtx} tokens`}</Text>
        <Text dimColor>{`ram ${(container.hardware.totalRamBytes / 1024 ** 3).toFixed(0)} GB · ${container.hardware.cores} cores · ${container.hardware.arch}`}</Text>
        <Text dimColor>{`provider ${container.config.model.provider} · embeddings ${container.embedderReady ? "on" : "off"} · grounding ${container.config.grounding.enabled ? "on" : "off"}`}</Text>
      </Box>
    </Box>
  );
}
