import { Box, Text, useInput } from "ink";
import TextInput from "ink-text-input";
import { useEffect, useState } from "react";
import type { Job, JobRun } from "../../../domain/entities";
import type { OpenArc } from "../../../composition/container";
import { useTheme } from "../theme";
import { age } from "../text/charts";
import { truncate } from "../text/width";

type Wizard = "name" | "cron" | "prompt" | null;

function when(date: Date | undefined): string {
  if (!date) return "—";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function JobsView({
  container,
  active,
  height,
  notify,
  onRun,
}: {
  container: OpenArc;
  active: boolean;
  height: number;
  notify: (text: string, tone?: "info" | "success" | "warning" | "danger") => void;
  onRun: (job: Job) => void;
}) {
  const { theme } = useTheme();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [index, setIndex] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [runs, setRuns] = useState<{ job: Job; rows: JobRun[] } | null>(null);
  const [wizard, setWizard] = useState<Wizard>(null);
  const [draft, setDraft] = useState("");
  const [form, setForm] = useState({ name: "", cron: "0 9 * * 1-5", prompt: "" });

  useEffect(() => {
    let cancelled = false;
    void container.jobs
      .list()
      .then((rows) => {
        if (cancelled) return;
        setJobs(rows);
        setIndex((current) => Math.min(current, Math.max(0, rows.length - 1)));
      })
      .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"));
    return () => {
      cancelled = true;
    };
  }, [container, refresh, notify]);

  const selected = jobs[index];

  useInput(
    (input, key) => {
      if (wizard) return;
      if (key.upArrow || input === "k") {
        setIndex((value) => Math.max(0, value - 1));
        return;
      }
      if (key.downArrow || input === "j") {
        setIndex((value) => Math.min(Math.max(0, jobs.length - 1), value + 1));
        return;
      }
      if (!selected) {
        if (input === "a") {
          setForm({ name: "", cron: "0 9 * * 1-5", prompt: "" });
          setDraft("");
          setWizard("name");
        }
        return;
      }
      if (input === " ") {
        void container.jobs
          .setEnabled(selected.name, !selected.enabled)
          .then(() => {
            setRefresh((value) => value + 1);
            notify(`${selected.name} ${selected.enabled ? "paused" : "enabled"}`, "success");
          })
          .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"));
        return;
      }
      if (input === "r") {
        onRun(selected);
        return;
      }
      if (input === "l") {
        void container.jobs
          .runs(selected.name, 8)
          .then((rows) => setRuns({ job: selected, rows }))
          .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"));
        return;
      }
      if (input === "a") {
        setForm({ name: "", cron: "0 9 * * 1-5", prompt: "" });
        setDraft("");
        setWizard("name");
        return;
      }
      if (input === "R") {
        setRefresh((value) => value + 1);
      }
    },
    { isActive: active && !wizard },
  );

  const submitWizard = (value: string) => {
    if (wizard === "name") {
      if (!value.trim()) return;
      setForm((current) => ({ ...current, name: value.trim() }));
      setDraft("");
      setWizard("cron");
      return;
    }
    if (wizard === "cron") {
      if (!value.trim()) return;
      setForm((current) => ({ ...current, cron: value.trim() }));
      setDraft("");
      setWizard("prompt");
      return;
    }
    if (wizard === "prompt") {
      const prompt = value.trim();
      if (!prompt) return;
      void container.jobs
        .add({ name: form.name, cron: form.cron, prompt })
        .then((job) => {
          setWizard(null);
          setRefresh((current) => current + 1);
          notify(`job “${job.name}” scheduled · next ${when(job.nextRunAt)}`, "success");
        })
        .catch((error) => notify(error instanceof Error ? error.message : String(error), "danger"));
    }
  };

  const listHeight = Math.max(3, Math.min(10, jobs.length || 6));

  return (
    <Box flexDirection="column" width="100%" height={height}>
      <Box justifyContent="space-between">
        <Text bold color={theme.accent}>
          Jobs
        </Text>
        <Text dimColor>
          {runs ? "runs view · esc close" : `${jobs.length} scheduled · ↑↓ select · a add`}
        </Text>
      </Box>

      {wizard ? (
        <Box borderStyle="round" borderColor={theme.accent} paddingX={1} flexDirection="column" marginTop={1}>
          <Text bold color={theme.accent}>
            {`New job · ${wizard}`}
          </Text>
          <Text dimColor>
            {wizard === "name"
              ? "A short name, such as Morning brief."
              : wizard === "cron"
                ? "Cron: minute hour day month weekday. Example 0 9 * * 1-5"
                : "The prompt the agent runs on schedule."}
          </Text>
          {wizard === "cron" ? (
            <Text dimColor>presets: 0 9 * * 1-5 · 0 * * * * · 30 8 * * * · 0 18 * * 5</Text>
          ) : null}
          <Box>
            <Text color={theme.accent}>{"❯ "}</Text>
            <TextInput
              value={draft}
              onChange={setDraft}
              onSubmit={submitWizard}
              placeholder={wizard === "name" ? form.name : wizard === "cron" ? form.cron : "prompt"}
            />
          </Box>
          <Text dimColor>enter next · esc cancel</Text>
        </Box>
      ) : null}

      <Box flexDirection="column" marginTop={1} height={listHeight}>
        {jobs.length === 0 ? (
          <Text dimColor>No jobs yet. Press a to create one.</Text>
        ) : (
          jobs.slice(0, listHeight).map((job, position) => {
            const chosen = position === index;
            return (
              <Box key={job.id} justifyContent="space-between">
                <Text
                  color={chosen ? "black" : theme.text}
                  backgroundColor={chosen ? theme.selection : undefined}
                >
                  {`${chosen ? "›" : " "} ${job.enabled ? "●" : "○"} ${job.name.slice(0, 26).padEnd(26)} ${job.cron.padEnd(15)}`}
                </Text>
                <Text dimColor>
                  {`next ${when(job.nextRunAt)} · ${job.lastStatus ?? "waiting"} · ${job.runCount}×`}
                </Text>
              </Box>
            );
          })
        )}
      </Box>

      {runs ? (
        <Box flexDirection="column" marginTop={1} flexGrow={1}>
          <Text bold color={theme.accent}>{`${runs.job.name} · recent runs`}</Text>
          {runs.rows.length === 0 ? (
            <Text dimColor>No runs yet.</Text>
          ) : (
            runs.rows.map((run) => (
              <Box key={run.id} flexDirection="column">
                <Text color={run.status === "ok" ? theme.success : run.status === "error" ? theme.danger : theme.warning}>
                  {`${when(run.startedAt)} · ${run.status} · session ${run.sessionId.slice(0, 8)}`}
                </Text>
                {run.error ? <Text dimColor>{run.error}</Text> : null}
                {run.output ? <Text>{truncate(run.output.replace(/\s+/g, " "), 150)}</Text> : null}
              </Box>
            ))
          )}
        </Box>
      ) : selected ? (
        <Box flexDirection="column" marginTop={1} flexGrow={1}>
          <Text dimColor>{`${selected.name} · ${selected.enabled ? "enabled" : "paused"} · ${selected.cron}`}</Text>
          <Text>{selected.prompt}</Text>
          <Text dimColor>
            {`created ${age(selected.createdAt)} ago · last ${selected.lastRunAt ? `${age(selected.lastRunAt)} ago` : "never"}${selected.lastError ? ` · error ${selected.lastError}` : ""}`}
          </Text>
          <Text dimColor>{"space toggle · r run now · l runs · a add · R refresh"}</Text>
        </Box>
      ) : null}
    </Box>
  );
}
