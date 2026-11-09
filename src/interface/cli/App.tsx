import { Box, Static, Text, useApp, useInput } from "ink";
import { useEffect, useMemo, useRef, useState } from "react";
import { randomUUID } from "node:crypto";
import type { ContextReport, Citation, CreatorProfile } from "../../domain/entities";
import type { AgentEvent } from "../../domain/events";
import type { ApprovalDecision, ApprovalGateway } from "../../domain/ports/platform";
import type { OpenArc } from "../../composition/container";
import { commandDetail, findCommand, type CommandSpec } from "./commands";
import { reactorArt } from "./brand";
import { ArcReactor, BrandHeader } from "./components/Brand";
import { StatusBar } from "./components/StatusBar";
import { ItemRow, type Item, type ItemRole } from "./components/ItemRow";
import { ApprovalCard, type PendingApproval } from "./components/ApprovalCard";
import { HelpOverlay } from "./components/HelpOverlay";
import { CommandPalette } from "./components/CommandPalette";
import { Composer } from "./components/Composer";
import { StudioSetup } from "./components/StudioSetup";
import type {
  CreatorProfileInput,
  CreatorProfilePatch,
} from "../../application/use-cases/studio/ManageCreatorProfiles";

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

function formatCreatorProfile(profile: CreatorProfile, active: boolean): string {
  const lines = [
    `${active ? "●" : "○"} ${profile.name}`,
    `niche: ${profile.niche || "(not set)"}`,
    `audience: ${profile.audience || "(not set)"}`,
    `platforms: ${profile.platforms.join(", ") || "(not set)"}`,
    `formats: ${profile.formats.join(", ") || "(not set)"}`,
    `duration: ${profile.durationPolicy || "(not set)"}`,
    `language: ${profile.language || "(not set)"} · script: ${profile.scriptStyle || "(not set)"}`,
    `tone: ${profile.tone || "(not set)"}`,
    `visual: ${profile.visualStyle || "(not set)"}`,
    `editor: ${profile.editor || "(not set)"}`,
    `competitors: ${profile.competitors.join(", ") || "(not set)"}`,
  ];
  if (profile.notes) lines.push(`notes: ${profile.notes}`);
  return lines.join("\n");
}

const STUDIO_FIELDS: Record<string, keyof CreatorProfilePatch> = {
  name: "name",
  niche: "niche",
  audience: "audience",
  platforms: "platforms",
  formats: "formats",
  duration: "durationPolicy",
  durationpolicy: "durationPolicy",
  language: "language",
  script: "scriptStyle",
  scriptstyle: "scriptStyle",
  tone: "tone",
  visual: "visualStyle",
  visualstyle: "visualStyle",
  competitors: "competitors",
  editor: "editor",
  notes: "notes",
};

const STUDIO_LIST_FIELDS = new Set<keyof CreatorProfilePatch>([
  "platforms",
  "formats",
  "competitors",
]);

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
  const [helpOpen, setHelpOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [studioSetup, setStudioSetup] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [brandFrame, setBrandFrame] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [tokensPerSecond, setTokensPerSecond] = useState<number | undefined>(undefined);

  const bufferRef = useRef("");
  const resolverRef = useRef<((decision: ApprovalDecision) => void) | null>(null);
  const alwaysRef = useRef<Set<string>>(new Set());
  const abortRef = useRef<AbortController | null>(null);
  const cancelledRef = useRef(false);
  const turnStartRef = useRef<number | null>(null);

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
          setHelpOpen(false);
          setPaletteOpen(false);
          setPending({ request });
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

  useEffect(() => {
    if (!busy) {
      setElapsedMs(0);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => setElapsedMs(Date.now() - started), 200);
    return () => clearInterval(timer);
  }, [busy]);

  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setBrandFrame((frame) => frame + 1), 160);
    return () => clearInterval(timer);
  }, [busy]);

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

  useInput((inputKey, key) => {
    if (pending || studioSetup) return;

    if (key.ctrl && inputKey === "k" && !busy) {
      setPaletteOpen(true);
      setHelpOpen(false);
      return;
    }
    if (key.ctrl && inputKey === "g") {
      setHelpOpen(true);
      setPaletteOpen(false);
      return;
    }
    if (key.escape) {
      if (helpOpen) {
        setHelpOpen(false);
        return;
      }
      if (paletteOpen) {
        setPaletteOpen(false);
        return;
      }
      if (busy) {
        cancelledRef.current = true;
        abortRef.current?.abort();
        setStatus("cancelling…");
        return;
      }
      if (input) setInput("");
      return;
    }

    if (helpOpen || paletteOpen || busy) return;

    if (key.upArrow) {
      if (history.length === 0) return;
      const next = historyIndex < 0 ? history.length - 1 : Math.max(0, historyIndex - 1);
      setHistoryIndex(next);
      setInput(history[next] ?? "");
      return;
    }
    if (key.downArrow) {
      if (historyIndex < 0) return;
      const next = historyIndex + 1;
      if (next >= history.length) {
        setHistoryIndex(-1);
        setInput("");
      } else {
        setHistoryIndex(next);
        setInput(history[next] ?? "");
      }
    }
  });

  const handle = (event: AgentEvent): void => {
    switch (event.type) {
      case "status":
        setStatus(event.message);
        break;
      case "turn.started":
        turnStartRef.current = Date.now();
        setTokensPerSecond(undefined);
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
        if (cancelledRef.current) break;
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
        if (cancelledRef.current) break;
        push("error", `${event.message}${event.hint ? `\n${event.hint}` : ""}`);
        break;
      case "turn.completed": {
        const started = turnStartRef.current;
        const elapsed = started ? Date.now() - started : 0;
        const completion = event.usage?.completionTokens;
        if (completion && elapsed > 0) {
          setTokensPerSecond(completion / (elapsed / 1000));
        }
        setStatus("");
        break;
      }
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
      case "/help": {
        if (argument) {
          const spec = findCommand(argument);
          if (!spec) {
            push("error", `Unknown command “${argument}”.`, "Press ctrl+g to browse every command.");
            return;
          }
          push("meta", commandDetail(spec));
          return;
        }
        setHelpOpen(true);
        setPaletteOpen(false);
        return;
      }
      case "/clear":
        setItems([]);
        setLive("");
        push("meta", "transcript cleared — the session and memory are unchanged.");
        return;
      case "/logo":
        push("meta", reactorArt("idle", brandFrame).join("\n"), "local-first intelligence");
        return;
      case "/new":
        setSessionId(randomUUID());
        setItems([]);
        setLive("");
        setSources([]);
        setReport(null);
        setTokensPerSecond(undefined);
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
      case "/studio": {
        try {
          const [verb, ...tail] = argument.split(/\s+/);
          const body = tail.join(" ").trim();
          const action = verb || "list";

          if (action === "setup" || action === "new") {
            setStudioSetup(true);
            setHelpOpen(false);
            setPaletteOpen(false);
            return;
          }

          if (action === "list" || action === "show") {
            const overview = await container.creatorProfiles.overview();
            if (overview.profiles.length === 0) {
              push(
                "meta",
                "No creator profile yet. Run /studio setup — OpenArc asks about the niche, audience, platforms, and language instead of assuming them.",
              );
              return;
            }
            push(
              "meta",
              overview.profiles
                .map((profile) => formatCreatorProfile(profile, profile.id === overview.active?.id))
                .join("\n\n"),
            );
            return;
          }

          if (action === "use") {
            const profile = await container.creatorProfiles.use(body);
            push("meta", `Studio now uses “${profile.name}”.\n${formatCreatorProfile(profile, true)}`);
            return;
          }

          if (action === "rm" || action === "remove") {
            const profile = await container.creatorProfiles.remove(body);
            const active = await container.creatorProfiles.active();
            push(
              "meta",
              `removed “${profile.name}”${
                active ? ` · Studio now uses “${active.name}”` : " · no profile is active"
              }`,
            );
            return;
          }

          if (action === "set") {
            const [fieldRaw, ...valueParts] = body.split(/\s+/);
            const field = fieldRaw ? STUDIO_FIELDS[fieldRaw.toLowerCase()] : undefined;
            const value = valueParts.join(" ").trim();
            if (!field) {
              push(
                "error",
                `Unknown Studio field “${fieldRaw ?? ""}”.`,
                `Fields: ${Object.keys(STUDIO_FIELDS).join(", ")}`,
              );
              return;
            }
            if (!value) {
              push("error", "Give the field a value.", `Example: /studio set ${fieldRaw} <value>`);
              return;
            }
            const active = await container.creatorProfiles.active();
            if (!active) {
              push("error", "No active creator profile.", "Run /studio setup first.");
              return;
            }
            const patch = (
              STUDIO_LIST_FIELDS.has(field)
                ? {
                    [field]: value
                      .split(",")
                      .map((item) => item.trim())
                      .filter(Boolean),
                  }
                : { [field]: value }
            ) as CreatorProfilePatch;
            const updated = await container.creatorProfiles.update(active.id, patch);
            push("meta", `updated ${fieldRaw}\n${formatCreatorProfile(updated, true)}`);
            return;
          }

          push(
            "meta",
            "usage: /studio setup · /studio list · /studio use <name> · /studio set <field> <value> · /studio rm <name>",
          );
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
    if (!text || busy || pending || helpOpen || paletteOpen || studioSetup) return;
    setInput("");
    setHistory((previous) => {
      if (previous[previous.length - 1] === text) return previous;
      return [...previous, text].slice(-60);
    });
    setHistoryIndex(-1);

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
    cancelledRef.current = false;
    turnStartRef.current = Date.now();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      for await (const event of container.agent.execute({
        text,
        sessionId,
        signal: controller.signal,
      })) {
        handle(event);
      }
    } catch (error) {
      if (!cancelledRef.current) {
        push("error", error instanceof Error ? error.message : String(error));
      }
    } finally {
      const cancelled = cancelledRef.current;
      abortRef.current = null;
      cancelledRef.current = false;
      turnStartRef.current = null;
      bufferRef.current = "";
      setLive("");
      setBusy(false);
      setStatus("");
      if (cancelled) push("meta", "Turn cancelled.");
    }
  };

  const streaming = live.trim().length > 0;
  const reactorState = pending
    ? "waiting"
    : busy
      ? status.startsWith("running")
        ? "tool"
        : "thinking"
      : "idle";

  return (
    <Box flexDirection="column" paddingX={1}>
      <BrandHeader
        agentName={identity.agentName}
        state={reactorState}
        frame={brandFrame}
        provider={container.config.model.provider}
      />

      <StatusBar
        state={reactorState}
        modelName={model.name}
        numCtx={model.ctx}
        used={report?.used ?? 0}
        grounding={container.config.grounding.enabled}
        sourceCount={sources.length}
        status={status}
        elapsedMs={elapsedMs}
        tokensPerSecond={tokensPerSecond}
      />

      <Static items={items}>{(item) => <ItemRow key={item.id} item={item} />}</Static>

      {streaming ? (
        <Box marginTop={1}>
          <ArcReactor state={reactorState} frame={brandFrame} compact />
          <Text>{` ${live}`}</Text>
        </Box>
      ) : null}

      {pending ? <ApprovalCard pending={pending} /> : null}

      {helpOpen ? <HelpOverlay onClose={() => setHelpOpen(false)} /> : null}

      {paletteOpen ? (
        <CommandPalette
          onClose={() => setPaletteOpen(false)}
          onSelect={(command: CommandSpec) => {
            setInput(`/${command.name}${command.usage.includes("<") || command.usage.includes("[") ? " " : ""}`);
            setPaletteOpen(false);
          }}
        />
      ) : null}

      {studioSetup ? (
        <StudioSetup
          onCancel={() => {
            setStudioSetup(false);
            push("meta", "Studio setup cancelled.");
          }}
          onComplete={async (input: CreatorProfileInput) => {
            const profile = await container.creatorProfiles.create(input);
            await container.creatorProfiles.use(profile.id);
            setStudioSetup(false);
            push(
              "meta",
              `created and activated “${profile.name}”.\n${formatCreatorProfile(profile, true)}`,
            );
          }}
        />
      ) : null}

      {!busy && !pending && !helpOpen && !paletteOpen && !studioSetup ? (
        <Composer value={input} onChange={setInput} onSubmit={(value) => void submit(value)} />
      ) : null}

      {!busy && !pending && !helpOpen && !paletteOpen && !studioSetup ? (
        <Box marginTop={1}>
          <Text dimColor>enter send · ctrl+k commands · ctrl+g help · ↑↓ history · ctrl+c quit</Text>
        </Box>
      ) : null}

      {busy && !pending ? (
        <Box marginTop={1}>
          <Text dimColor>esc cancel the current turn</Text>
        </Box>
      ) : null}
    </Box>
  );
}
