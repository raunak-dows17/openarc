import { Box, Static, Text, useApp, useInput } from "ink";
import TextInput from "ink-text-input";
import { useEffect, useMemo, useRef, useState } from "react";
import { randomUUID } from "node:crypto";
import type { ContextReport, Citation } from "../../domain/entities";
import type { AgentEvent } from "../../domain/events";
import type { ApprovalDecision, ApprovalGateway } from "../../domain/ports/platform";
import type { OpenArc } from "../../composition/container";

type ItemRole = "user" | "assistant" | "tool" | "meta" | "error";

interface Item {
  id: string;
  role: ItemRole;
  text: string;
  meta?: string;
}

interface PendingApproval {
  name: string;
  args: string;
  reason: string;
}

interface Props {
  container: OpenArc;
  sessionId: string;
}

function formatWhen(date: Date | undefined): string {
  if (!date) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function ItemRow({ item }: { item: Item }) {
  if (item.role === "user") {
    return (
      <Box marginTop={1}>
        <Text color="cyan">{"❯ "}</Text>
        <Text bold>{item.text}</Text>
      </Box>
    );
  }
  if (item.role === "tool") {
    return (
      <Box marginTop={1} flexDirection="column">
        <Text dimColor>{`  ⚙ ${item.meta ?? "tool"}`}</Text>
        <Box paddingLeft={4}>
          <Text dimColor>{item.text.split("\n").slice(0, 6).join("\n").slice(0, 700)}</Text>
        </Box>
      </Box>
    );
  }
  if (item.role === "meta") {
    return (
      <Box marginTop={1} paddingLeft={2}>
        <Text dimColor>{item.text}</Text>
      </Box>
    );
  }
  if (item.role === "error") {
    return (
      <Box marginTop={1} borderStyle="round" borderColor="red" paddingX={1}>
        <Text color="red">{item.text}</Text>
      </Box>
    );
  }
  return (
    <Box marginTop={1} flexDirection="column">
      <Text>{item.text}</Text>
      {item.meta ? <Text dimColor>{item.meta}</Text> : null}
    </Box>
  );
}

export function App({ container, sessionId: initialSession }: Props) {
  const { exit } = useApp();
  const [items, setItems] = useState<Item[]>([]);
  const [input, setInput] = useState("");
  const [live, setLive] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingApproval | null>(null);
  const [sessionId, setSessionId] = useState(initialSession);
  const [sources, setSources] = useState<Citation[]>([]);
  const [model, setModel] = useState({ name: container.modelName, ctx: container.plan.numCtx });
  const [report, setReport] = useState<ContextReport | null>(null);
  const [identity, setIdentity] = useState(container.profile);

  const bufferRef = useRef("");
  const resolverRef = useRef<((decision: ApprovalDecision) => void) | null>(null);
  const alwaysRef = useRef<Set<string>>(new Set());

  const gateway = useMemo<ApprovalGateway>(
    () => ({
      request: (request) => {
        if (alwaysRef.current.has(request.call.name)) {
          return Promise.resolve("approve");
        }
        return new Promise<ApprovalDecision>((resolve) => {
          resolverRef.current = (decision) => {
            if (decision === "always") alwaysRef.current.add(request.call.name);
            resolve(decision);
          };
          setPending({
            name: request.call.name,
            args: JSON.stringify(request.call.args, null, 2).slice(0, 900),
            reason: request.reason,
          });
        });
      },
    }),
    [],
  );

  useEffect(() => {
    container.setApprovals(gateway);
  }, [container, gateway]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (!bufferRef.current) return;
      const chunk = bufferRef.current;
      bufferRef.current = "";
      setLive((previous) => previous + chunk);
    }, 60);
    return () => clearInterval(timer);
  }, []);

  const push = (role: ItemRole, text: string, meta?: string): void => {
    setItems((previous) => [
      ...previous,
      { id: randomUUID(), role, text, ...(meta ? { meta } : {}) },
    ]);
  };

  const resolveApproval = (decision: ApprovalDecision): void => {
    const resolver = resolverRef.current;
    resolverRef.current = null;
    setPending(null);
    resolver?.(decision);
  };

  useInput(
    (inputKey, key) => {
      if (!pending) return;
      if (inputKey === "a") resolveApproval("always");
      else if (inputKey === "y" || key.return) resolveApproval("approve");
      else if (inputKey === "n" || key.escape) resolveApproval("deny");
    },
    { isActive: pending !== null },
  );

  const handle = (event: AgentEvent): void => {
    switch (event.type) {
      case "status":
        setStatus(event.message);
        break;
      case "assistant.delta":
        bufferRef.current += event.text;
        break;
      case "retrieval":
        setSources(event.sources);
        break;
      case "context":
        setReport(event.report);
        break;
      case "tool.requested":
        setStatus(`running ${event.call.name}…`);
        break;
      case "tool.completed":
        setStatus("");
        push(
          "tool",
          event.result.summary,
          `${event.result.name} · ${event.result.ok ? "ok" : "failed"} · ${event.result.durationMs}ms`,
        );
        break;
      case "approval.requested":
        setStatus("waiting for your approval");
        break;
      case "approval.resolved":
        setStatus("");
        break;
      case "assistant.message":
        bufferRef.current = "";
        setLive("");
        push(
          "assistant",
          event.text,
          event.citations.length > 0
            ? `sources: ${event.citations.map((citation, index) => `[${index + 1}] ${citation.url}`).join("  ")}`
            : undefined,
        );
        setSources(event.citations);
        break;
      case "error":
        push("error", `${event.message}${event.hint ? `\n${event.hint}` : ""}`);
        break;
      case "turn.completed":
        setStatus("");
        break;
      case "turn.started":
        break;
    }
  };

  const runCommand = async (raw: string): Promise<void> => {
    const [command, ...rest] = raw.trim().split(/\s+/);
    const argument = rest.join(" ").trim();

    switch (command) {
      case "/exit":
      case "/quit":
        exit();
        return;
      case "/help":
        push(
          "meta",
          [
            "/model <name>  switch model       /models   list installed models",
            "/memory        memory + knowledge  /sources  last citations",
            "/context       context budget      /new      start a new session",
            "/good [note]   rate the last turn  /bad [note]  rate it as wrong",
            "/stats         feedback + models   /exit       quit",
            "/profile       who I am            /name <text>     rename the agent",
            "/callme <text> set your name       /personas        list personas",
            "/persona ...   add|use|edit|rm     /instructions    list instructions",
            "/instruction   add|on|off|rm <ref>",
            "/jobs          list scheduled jobs  /job add <name> :: <cron> :: <prompt>",
            "/job on|off|rm|run|runs <name>",
            "/skills        skills + drafts     /skill approve|reject|on|off|rm <name>",
            "/tools         authored tools      /tool approve|reject|on|off|rm <name>",
            "/author        draft a skill or tool now",
          ].join("\n"),
        );
        return;
      case "/new":
        setSessionId(randomUUID());
        setItems([]);
        setLive("");
        setSources([]);
        push("meta", "started a new session");
        return;
      case "/models": {
        const models = await container.models.listModels();
        push(
          "meta",
          models
            .map((entry) =>
              entry.sizeBytes > 0
                ? `- ${entry.name} (${(entry.sizeBytes / 1024 ** 3).toFixed(1)} GB)`
                : `- ${entry.name}`,
            )
            .join("\n") || "no models",
        );
        return;
      }
      case "/model": {
        if (!argument) {
          push("meta", `current: ${container.modelName}`);
          return;
        }
        setBusy(true);
        setStatus(`switching to ${argument}…`);
        try {
          await container.setModel(argument);
          setModel({ name: container.modelName, ctx: container.plan.numCtx });
          push("meta", `now using ${container.modelName} at ${container.plan.numCtx} tokens`);
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        } finally {
          setBusy(false);
          setStatus("");
        }
        return;
      }
      case "/good":
      case "/bad": {
        try {
          const outcome = await container.feedback.execute({
            sessionId,
            rating: command === "/good" ? "good" : "bad",
            ...(argument ? { note: argument } : {}),
          });
          push(
            "meta",
            command === "/good"
              ? `Thanks — reinforced ${outcome.memoryAdjusted} memor${outcome.memoryAdjusted === 1 ? "y" : "ies"} and ${outcome.knowledgeAdjusted} source${outcome.knowledgeAdjusted === 1 ? "" : "s"}.`
              : `Noted — decayed ${outcome.memoryAdjusted} memor${outcome.memoryAdjusted === 1 ? "y" : "ies"} and disputed ${outcome.knowledgeAdjusted} source${outcome.knowledgeAdjusted === 1 ? "" : "s"}. They will be re-verified next time.`,
          );
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/stats": {
        const [feedback, models, memory, knowledge] = await Promise.all([
          container.learning.feedbackStats(),
          container.learning.modelStats(),
          container.memory.stats(),
          container.knowledge.stats(),
        ]);
        const modelLines =
          models.length === 0
            ? "no rated turns yet"
            : models
                .map((stat) => {
                  const rate = stat.tasks > 0 ? Math.round((stat.wins / stat.tasks) * 100) : 0;
                  return `${stat.model}: ${stat.wins}/${stat.tasks} good (${rate}%)`;
                })
                .join("\n");
        push(
          "meta",
          [
            `feedback: ${feedback.good} good · ${feedback.bad} bad · ${feedback.unrated} unrated`,
            `memory: ${memory.count} · knowledge: ${knowledge.count} (${knowledge.fresh} fresh, ${knowledge.stale} stale)`,
            "models:",
            modelLines,
          ].join("\n"),
        );
        return;
      }
      case "/profile": {
        try {
          const overview = await container.profiles.overview();
          setIdentity(overview.profile);
          push(
            "meta",
            [
              `agent: ${overview.profile.agentName}`,
              `user: ${overview.profile.userName || "(not set)"}`,
              `persona: ${overview.activePersona.name}`,
              `personas: ${overview.personas.length}`,
            ].join("\n"),
          );
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/name": {
        if (!argument) {
          push("meta", `current: ${identity.agentName}`);
          return;
        }
        try {
          const profile = await container.profiles.setAgentName(argument);
          setIdentity(profile);
          push("meta", `I'll go by ${profile.agentName}.`);
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/callme": {
        if (!argument) {
          push("meta", `current: ${identity.userName || "(not set)"}`);
          return;
        }
        try {
          const profile = await container.profiles.setUserName(
            argument.toLowerCase() === "clear" ? "" : argument,
          );
          setIdentity(profile);
          push("meta", profile.userName ? `I'll call you ${profile.userName}.` : "I won't use a name.");
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/personas": {
        try {
          const overview = await container.profiles.overview();
          push(
            "meta",
            overview.personas
              .map(
                (persona) =>
                  `${persona.id === overview.activePersona.id ? "●" : "○"} ${persona.name} — ${persona.prompt.slice(0, 90)}`,
              )
              .join("\n"),
          );
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/persona": {
        try {
          if (!argument) {
            const overview = await container.profiles.overview();
            push("meta", `${overview.activePersona.name}: ${overview.activePersona.prompt}`);
            return;
          }

          const [verb, ...rest] = argument.split(/\s+/);
          if (verb === "add" || verb === "edit") {
            const body = rest.join(" ");
            const splitAt = body.indexOf("::");
            if (splitAt < 0) {
              push("error", `Use /persona ${verb} <name> :: <prompt>`);
              return;
            }
            const name = body.slice(0, splitAt).trim();
            const prompt = body.slice(splitAt + 2).trim();
            if (verb === "add") {
              const persona = await container.profiles.addPersona({ name, prompt, use: true });
              setIdentity({ ...container.profile });
              push("meta", `added and switched to ${persona.name}`);
            } else {
              const persona = await container.profiles.editPersona(name, { prompt });
              setIdentity({ ...container.profile });
              push("meta", `updated ${persona.name}`);
            }
            return;
          }

          if (verb === "rm" || verb === "remove") {
            const persona = await container.profiles.removePersona(rest.join(" "));
            push("meta", `removed ${persona.name}`);
            return;
          }

          const reference = verb === "use" ? rest.join(" ") : argument;
          const persona = await container.profiles.usePersona(reference);
          setIdentity({ ...container.profile });
          push("meta", `now speaking as ${persona.name}`);
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/instructions": {
        try {
          const all = await container.instructions.list();
          push(
            "meta",
            all.length === 0
              ? "no instructions yet — /instruction add global <name> :: <content>"
              : all
                  .map(
                    (instruction) =>
                      `${instruction.enabled ? "on " : "off"} ${instruction.scope.padEnd(7)} ${instruction.id.slice(0, 8)} ${instruction.name}${instruction.scope === "session" && instruction.sessionId ? ` (${instruction.sessionId.slice(0, 8)})` : ""}`,
                  )
                  .join("\n"),
          );
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/instruction": {
        try {
          const [verb, ...rest] = argument.split(/\s+/);
          if (!verb) {
            push("meta", "usage: /instruction add <scope> <name> :: <content> · on|off|rm <ref>");
            return;
          }
          if (verb === "add") {
            const [scope, ...tail] = rest;
            const body = tail.join(" ");
            const splitAt = body.indexOf("::");
            if (!scope || splitAt < 0 || !["global", "agent", "session"].includes(scope)) {
              push("error", "Use /instruction add <global|agent|session> <name> :: <content>");
              return;
            }
            const instruction = await container.instructions.add({
              scope: scope as "global" | "agent" | "session",
              name: body.slice(0, splitAt).trim(),
              content: body.slice(splitAt + 2).trim(),
              ...(scope === "session" ? { sessionId } : {}),
            });
            push("meta", `added ${instruction.scope} instruction “${instruction.name}”`);
            return;
          }
          if (verb === "on" || verb === "off") {
            const instruction = await container.instructions.setEnabled(rest.join(" "), verb === "on");
            push("meta", `${verb === "on" ? "enabled" : "disabled"} ${instruction.name}`);
            return;
          }
          if (verb === "rm" || verb === "remove") {
            const instruction = await container.instructions.remove(rest.join(" "));
            push("meta", `removed ${instruction.name}`);
            return;
          }
          push("meta", "usage: /instruction add <scope> <name> :: <content> · on|off|rm <ref>");
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/jobs": {
        try {
          const jobs = await container.jobs.list();
          push(
            "meta",
            jobs.length === 0
              ? "no jobs yet — /job add <name> :: <cron> :: <prompt>"
              : jobs
                  .map(
                    (job) =>
                      `${job.enabled ? "on " : "off"} ${job.name} · ${job.cron} · next ${formatWhen(
                        job.nextRunAt,
                      )} · ${job.lastStatus ?? "waiting"} · ${job.runCount} run(s)`,
                  )
                  .join("\n"),
          );
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/job": {
        try {
          const [verb, ...tail] = argument.split(/\s+/);
          const body = tail.join(" ").trim();

          if (verb === "add") {
            const first = body.indexOf("::");
            const second = first >= 0 ? body.indexOf("::", first + 2) : -1;
            if (first < 0 || second < 0) {
              push("error", "Use /job add <name> :: <cron> :: <prompt>");
              return;
            }
            const job = await container.jobs.add({
              name: body.slice(0, first).trim(),
              cron: body.slice(first + 2, second).trim(),
              prompt: body.slice(second + 2).trim(),
            });
            push("meta", `added "${job.name}" · next run ${formatWhen(job.nextRunAt)}`);
            return;
          }

          if (!body) {
            push("meta", "usage: /job add <name> :: <cron> :: <prompt> · on|off|rm|run|runs <name>");
            return;
          }

          if (verb === "on" || verb === "off") {
            const job = await container.jobs.setEnabled(body, verb === "on");
            push(
              "meta",
              `${verb === "on" ? "enabled" : "disabled"} "${job.name}"${
                job.nextRunAt ? ` · next run ${formatWhen(job.nextRunAt)}` : ""
              }`,
            );
            return;
          }

          if (verb === "rm" || verb === "remove") {
            const job = await container.jobs.remove(body);
            push("meta", `removed "${job.name}"`);
            return;
          }

          if (verb === "runs") {
            const job = await container.jobs.require(body);
            const runs = await container.jobs.runs(body, 5);
            push(
              "meta",
              runs.length === 0
                ? `"${job.name}" has not run yet`
                : runs
                    .map(
                      (run) =>
                        `${formatWhen(run.startedAt)} ${run.status}${
                          run.error ? ` · ${run.error}` : ""
                        }`,
                    )
                    .join("\n"),
            );
            return;
          }

          if (verb === "run") {
            const job = await container.jobs.require(body);
            setBusy(true);
            setStatus(`running job "${job.name}"…`);
            // A job run is unattended even when started from the TUI.
            container.setApprovals({ request: async () => "deny" });
            try {
              const run = await container.runJob.execute(job);
              push(
                run.status === "ok" ? "assistant" : "error",
                run.output ?? run.error ?? "(no output)",
                `${job.name} · ${run.status} · session ${run.sessionId.slice(0, 8)}`,
              );
            } finally {
              container.setApprovals(gateway);
              setBusy(false);
              setStatus("");
            }
            return;
          }

          push("meta", "usage: /job add <name> :: <cron> :: <prompt> · on|off|rm|run|runs <name>");
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/skills": {
        try {
          const skills = await container.authoring.listSkills();
          push(
            "meta",
            skills.length === 0
              ? "no skills yet — /author drafts one, or ask me to use skill_propose"
              : skills
                  .map(
                    (skill) =>
                      `${skill.status === "pending" ? "pending" : skill.enabled ? "on " : "off"} ${skill.name} · ${skill.description}`,
                  )
                  .join("\n"),
          );
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/skill": {
        const [verb, ...tail] = argument.split(/\s+/);
        const name = tail.join(" ").trim();
        if (!verb || !name) {
          push("meta", "usage: /skill approve|reject|on|off|rm <name>");
          return;
        }
        try {
          if (verb === "approve") {
            const skill = await container.authoring.approveSkill(name);
            push("meta", `approved skill “${skill.name}” — load it with skill_read`);
          } else if (verb === "reject") {
            const skill = await container.authoring.rejectSkill(name);
            push("meta", `rejected skill “${skill.name}”`);
          } else if (verb === "on" || verb === "off") {
            const skill = await container.authoring.setSkillEnabled(name, verb === "on");
            push("meta", `${verb === "on" ? "enabled" : "disabled"} skill “${skill.name}”`);
          } else if (verb === "rm" || verb === "remove") {
            const skill = await container.authoring.removeSkill(name);
            push("meta", `removed skill “${skill.name}”`);
          } else {
            push("meta", "usage: /skill approve|reject|on|off|rm <name>");
          }
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/tools": {
        try {
          const tools = await container.authoring.listTools();
          push(
            "meta",
            tools.length === 0
              ? "no authored tools yet — /author drafts one, or ask me to use tool_propose"
              : tools
                  .map(
                    (tool) =>
                      `${tool.status === "pending" ? "pending" : tool.enabled ? "on " : "off"} ${tool.name} · ${tool.spec.kind} · ${tool.description}`,
                  )
                  .join("\n"),
          );
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/tool": {
        const [verb, ...tail] = argument.split(/\s+/);
        const name = tail.join(" ").trim();
        if (!verb || !name) {
          push("meta", "usage: /tool approve|reject|on|off|rm <name>");
          return;
        }
        try {
          if (verb === "approve") {
            const tool = await container.authoring.approveTool(name);
            await container.refreshAuthoredTools();
            push("meta", `approved tool “${tool.name}” — it is callable now`);
          } else if (verb === "reject") {
            const tool = await container.authoring.rejectTool(name);
            push("meta", `rejected tool “${tool.name}”`);
          } else if (verb === "on" || verb === "off") {
            const tool = await container.authoring.setToolEnabled(name, verb === "on");
            await container.refreshAuthoredTools();
            push("meta", `${verb === "on" ? "enabled" : "disabled"} tool “${tool.name}”`);
          } else if (verb === "rm" || verb === "remove") {
            const tool = await container.authoring.removeTool(name);
            await container.refreshAuthoredTools();
            push("meta", `removed tool “${tool.name}”`);
          } else {
            push("meta", "usage: /tool approve|reject|on|off|rm <name>");
          }
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "/author": {
        setBusy(true);
        setStatus("drafting a skill or tool…");
        try {
          const outcome = await container.author.propose();
          if (outcome.kind === "skipped") {
            push("meta", `no draft: ${outcome.reason}`);
          } else {
            push(
              "meta",
              `drafted ${outcome.kind} “${outcome.name}” — approve with /${outcome.kind} approve ${outcome.name}`,
            );
          }
        } catch (error) {
          push("error", error instanceof Error ? error.message : String(error));
        } finally {
          setBusy(false);
          setStatus("");
        }
        return;
      }
      case "/memory": {
        const memory = await container.memory.stats();
        const knowledge = await container.knowledge.stats();
        push(
          "meta",
          `memories: ${memory.count} (${Object.entries(memory.byKind)
            .filter(([, count]) => count > 0)
            .map(([kind, count]) => `${kind} ${count}`)
            .join(", ") || "empty"})\nknowledge: ${knowledge.count} · ${knowledge.fresh} fresh · ${knowledge.stale} stale`,
        );
        return;
      }
      case "/sources":
        push(
          "meta",
          sources.length === 0
            ? "no sources in the last turn"
            : sources
                .map((citation, index) => `[${index + 1}] ${citation.title ?? citation.url}\n    ${citation.url}${citation.stale ? " (stale)" : ""}`)
                .join("\n"),
        );
        return;
      case "/context":
        push(
          "meta",
          report
            ? `${report.used}/${report.numCtx} tokens · ${JSON.stringify(report.sections)} · omitted ${report.omittedHistory} turns · ${report.memoryHits} memories · ${report.evidenceHits} evidence · ${report.toolCount} tools`
            : "no context report yet",
        );
        return;
      default:
        push("meta", `unknown command ${command} — try /help`);
    }
  };

  const submit = async (value: string): Promise<void> => {
    const text = value.replace(/[\r\n]/g, "").trim();
    if (!text || busy || pending) return;
    setInput("");

    if (text.startsWith("/")) {
      await runCommand(text);
      return;
    }

    push("user", text);
    setBusy(true);
    setStatus("thinking…");
    setSources([]);
    setLive("");
    bufferRef.current = "";

    try {
      for await (const event of container.agent.execute({ text, sessionId })) {
        handle(event);
      }
    } catch (error) {
      push("error", error instanceof Error ? error.message : String(error));
    } finally {
      bufferRef.current = "";
      setLive("");
      setBusy(false);
      setStatus("");
    }
  };

  const streaming = live.trim().length > 0;

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box>
        <Text bold color="magenta">
          openarc
        </Text>
        <Text dimColor>{`  ${identity.agentName} · ${model.name} · ${model.ctx} ctx · grounding ${container.config.grounding.enabled ? "on" : "off"}`}</Text>
      </Box>

      <Static items={items}>{(item) => <ItemRow key={item.id} item={item} />}</Static>

      {streaming ? (
        <Box marginTop={1}>
          <Text color="cyan">{"● "}</Text>
          <Text>{live}</Text>
        </Box>
      ) : null}

      {pending ? (
        <Box marginTop={1} flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1}>
          <Text bold>Approval needed · {pending.name}</Text>
          <Text dimColor>{pending.reason}</Text>
          <Text>{pending.args}</Text>
          <Text color="yellow">y approve · a always allow this tool · n deny</Text>
        </Box>
      ) : null}

      {status && !pending ? (
        <Box marginTop={1} paddingLeft={2}>
          <Text dimColor>… {status}</Text>
        </Box>
      ) : null}

      {!busy && !pending ? (
        <Box marginTop={1}>
          <Text color="cyan">{"❯ "}</Text>
          <TextInput
            value={input}
            onChange={(value) => {
              // Ink can coalesce fast keystrokes and Enter into one chunk, in
              // which case "\r" arrives as text. Treat it as a submit anyway.
              const newline = value.search(/[\r\n]/);
              if (newline === -1) {
                setInput(value);
                return;
              }
              const head = value.slice(0, newline).replace(/[\r\n]/g, "");
              const rest = value.slice(newline + 1).replace(/[\r\n]/g, "");
              setInput(rest);
              if (head.trim()) void submit(head);
            }}
            onSubmit={(value) => {
              setInput("");
              void submit(value);
            }}
            placeholder="ask anything · /help for commands"
          />
        </Box>
      ) : null}

      {!busy && !pending ? (
        <Box marginTop={1}>
          <Text dimColor>enter send · /good · /bad · /help · ctrl+c quit</Text>
        </Box>
      ) : null}
    </Box>
  );
}
