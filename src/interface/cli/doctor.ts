import { statSync } from "node:fs";
import { loadConfig } from "../../adapters/config/TomlConfig";
import { profileFrom } from "../../application/config";
import { SystemProfiler } from "../../adapters/config/SystemProfiler";
import { buildChatModel, buildEmbedder, chooseOllamaModel, planFor } from "../../composition/models";
import { Database } from "../../adapters/persistence/sqlite/Database";
import { SqliteKnowledgeLedger } from "../../adapters/persistence/sqlite/SqliteKnowledgeLedger";
import { SqliteLearningStore } from "../../adapters/persistence/sqlite/SqliteLearningStore";
import { SqliteInstructionStore } from "../../adapters/persistence/sqlite/SqliteInstructionStore";
import { SqliteJobStore } from "../../adapters/persistence/sqlite/SqliteJobStore";
import { SqliteProfileStore } from "../../adapters/persistence/sqlite/SqliteProfileStore";
import { SqliteMemoryStore } from "../../adapters/persistence/sqlite/SqliteMemoryStore";
import { FileAuthoringStore } from "../../adapters/persistence/files/FileAuthoringStore";
import { DuckDuckGoSearch } from "../../adapters/search/DuckDuckGoSearch";
import { toMessage } from "../../domain/errors";
import { VERSION } from "../../version";
import { bytes, heading, row, style } from "./style";

export async function runDoctor(options: { model?: string } = {}): Promise<number> {
  const lines: string[] = [];
  lines.push(`${style.bold(`openarc ${VERSION}`)} ${style.dim("— doctor")}`);

  const config = loadConfig();
  const hardware = new SystemProfiler().profile();

  lines.push(heading("system"));
  lines.push(row("machine", `${hardware.cpuModel} · ${bytes(hardware.totalRamBytes)} · ${hardware.platform} ${hardware.arch}`));
  if (hardware.freeRamBytes !== undefined) {
    lines.push(
      row(
        "memory",
        `${bytes(hardware.freeRamBytes)} free of ${bytes(hardware.totalRamBytes)} · ${hardware.cores} cores`,
      ),
    );
  }
  if (hardware.gpuModel) {
    const memory = hardware.unifiedMemory
      ? "unified memory"
      : hardware.gpuVramBytes
        ? `${bytes(hardware.gpuVramBytes)} VRAM`
        : "VRAM unknown";
    lines.push(row("gpu", `${hardware.gpuModel} · ${memory}`));
  }
  if (hardware.diskFreeBytes !== undefined && hardware.diskTotalBytes !== undefined) {
    lines.push(
      row("disk", `${bytes(hardware.diskFreeBytes)} free of ${bytes(hardware.diskTotalBytes)}`),
    );
  }
  lines.push(row("node", process.version));
  lines.push(row("home", config.paths.home));

  lines.push(heading("model"));
  lines.push(row("provider", config.model.provider));
  lines.push(row("endpoint", config.model.baseUrl));
  const provider = buildChatModel(config);

  if (config.model.provider !== "ollama") {
    lines.push(row("api key", config.model.apiKey ? style.green("set") : style.yellow("missing")));
  }

  let installed: Array<{ name: string; sizeBytes: number }> = [];
  let listError: string | undefined;
  try {
    installed = await provider.listModels();
  } catch (error) {
    listError = toMessage(error);
  }

  if (config.model.provider === "ollama") {
    if (listError) {
      lines.push(row("status", style.red("down")));
      lines.push(row("error", listError));
      lines.push("");
      lines.push(style.yellow("Start Ollama with `ollama serve`, then run this again."));
      console.log(lines.join("\n"));
      return 1;
    }

    if (installed.length === 0) {
      lines.push(row("models", style.yellow("none installed")));
      lines.push("");
      lines.push(style.yellow("Install one with `ollama pull qwen3:8b` (about 5 GB)."));
      console.log(lines.join("\n"));
      return 1;
    }

    const chosen = chooseOllamaModel(options.model || config.model.name, installed);
    lines.push(row("status", style.green(`up · ${installed.length} model(s)`)));
    try {
      const spec = await provider.describe(chosen);
      const plan = planFor(config, hardware, spec);
      lines.push(
        row(
          "model",
          `${style.cyan(spec.name)} · ${bytes(spec.sizeBytes)}${spec.parameterSize ? ` · ${spec.parameterSize}` : ""}${spec.family ? ` · ${spec.family}` : ""}`,
        ),
      );
      lines.push(row("context", `${plan.numCtx} tokens · kv ${(plan.kvBytesPerToken / 1024).toFixed(0)} KB/token`));
      lines.push(row("why", style.dim(plan.rationale)));
    } catch (error) {
      lines.push(row("model", style.red(`could not inspect ${chosen}: ${toMessage(error)}`)));
    }
    lines.push(row("installed", installed.map((model) => model.name).join(", ")));
  } else {
    lines.push(
      row(
        "status",
        listError
          ? style.yellow("model list unavailable")
          : style.green(`up · ${installed.length} model(s)`),
      ),
    );
    if (listError) lines.push(row("error", style.dim(listError)));

    const chosen = (options.model || config.model.name).trim();
    if (!chosen) {
      lines.push(row("model", style.red("not configured — set [model].name")));
    } else {
      try {
        const spec = await provider.describe(chosen);
        const plan = planFor(config, hardware, spec);
        lines.push(row("model", `${style.cyan(spec.name)} · ${spec.family ?? "cloud"}`));
        lines.push(row("context", `${plan.numCtx} tokens · ${style.dim(plan.rationale)}`));
      } catch (error) {
        lines.push(row("model", style.red(`could not inspect ${chosen}: ${toMessage(error)}`)));
      }
    }

    if (installed.length > 0) {
      const names = installed.slice(0, 8).map((model) => model.name);
      const more = installed.length > names.length ? ` … +${installed.length - names.length}` : "";
      lines.push(row("available", `${names.join(", ")}${more}`));
    }
  }

  const embedder = buildEmbedder(config);
  const embedderReady = config.embed.enabled ? await embedder.available() : false;
  const embedHint =
    config.embed.provider === "ollama"
      ? `ollama pull ${config.embed.model}`
      : "check [embed].api_key and [embed].model";
  lines.push(
    row(
      "embeddings",
      !config.embed.enabled
        ? style.dim("off")
        : embedderReady
          ? style.green(`${config.embed.provider} · ${config.embed.model} · ready`)
          : style.yellow(`${config.embed.provider} · ${config.embed.model} · not ready (keyword search only)`) +
            `\n${" ".repeat(16)}${style.dim(embedHint)}`,
    ),
  );

  lines.push(heading("memory"));
  try {
    const db = new Database(config.paths.db);
    const memory = new SqliteMemoryStore(db);
    const knowledge = new SqliteKnowledgeLedger(db);
    const learning = new SqliteLearningStore(db);
    const profileStore = new SqliteProfileStore(db);
    const instructionStore = new SqliteInstructionStore(db);
    const jobStore = new SqliteJobStore(db);
    const memoryStats = await memory.stats();
    const knowledgeStats = await knowledge.stats();
    const feedback = await learning.feedbackStats();
    const models = await learning.modelStats();
    const state = await profileStore.ensure(profileFrom(config), new Date());
    const personas = await profileStore.listPersonas();
    const rules = await instructionStore.list();
    const jobs = await jobStore.list();
    const authoringStore = new FileAuthoringStore(config.paths);
    const skills = await authoringStore.listSkills();
    const authoredTools = await authoringStore.listTools();
    db.close();
    const size = statSync(config.paths.db).size;
    const activePersona = personas.find((persona) => persona.id === state.activePersonaId);
    lines.push(row("memories", `${memoryStats.count} · ${Object.entries(memoryStats.byKind).filter(([, count]) => count > 0).map(([kind, count]) => `${kind} ${count}`).join(", ") || "empty"}`));
    lines.push(row("knowledge", `${knowledgeStats.count} · ${knowledgeStats.fresh} fresh · ${knowledgeStats.stale} stale`));
    lines.push(row("agent", `${state.profile.agentName}${state.profile.userName ? ` · for ${state.profile.userName}` : ""} · persona ${activePersona?.name ?? "missing"}`));
    lines.push(row("personas", `${personas.length} · ${personas.map((persona) => persona.name).join(", ")}`));
    lines.push(row("instructions", `${rules.length} · ${rules.filter((rule) => rule.enabled).length} on`));
    lines.push(row("jobs", `${jobs.length} · ${jobs.filter((job) => job.enabled).length} active`));
    const pendingSkills = skills.filter((skill) => skill.status === "pending").length;
    const pendingTools = authoredTools.filter((tool) => tool.status === "pending").length;
    lines.push(
      row(
        "skills",
        `${skills.filter((skill) => skill.status === "active").length} active · ${pendingSkills} pending` +
          (pendingSkills > 0 ? style.dim(" · approve with `openarc skill approve <name>`") : ""),
      ),
    );
    lines.push(
      row(
        "authored tools",
        `${authoredTools.filter((tool) => tool.status === "active").length} active · ${pendingTools} pending` +
          (pendingTools > 0 ? style.dim(" · approve with `openarc tool approve <name>`") : ""),
      ),
    );
    lines.push(row("feedback", `${feedback.good} good · ${feedback.bad} bad · ${feedback.unrated} unrated`));
    if (models[0]) {
      lines.push(
        row(
          "best model",
          `${models[0].model} · ${models[0].wins}/${models[0].tasks} good`,
        ),
      );
    }
    lines.push(row("database", `${bytes(size)} · ${config.paths.db}`));
  } catch (error) {
    lines.push(row("database", style.red(toMessage(error))));
  }

  lines.push(heading("tools"));
  try {
    const started = performance.now();
    const results = await new DuckDuckGoSearch().search("openarc local agent", { limit: 1 });
    const elapsed = Math.round(performance.now() - started);
    lines.push(row("search", style.green(`duckduckgo ok · ${elapsed}ms · ${results.length} result(s)`)));
  } catch (error) {
    lines.push(row("search", style.yellow(`duckduckgo unavailable: ${toMessage(error)}`)));
  }
  lines.push(row("workspace", config.paths.workspace));
  lines.push(row("approvals", config.tools.approval));

  lines.push(heading("interfaces"));
  lines.push(
    row(
      "authoring",
      config.authoring.enabled
        ? style.green(
            `on · idle ${config.authoring.idleMinutes}m · every ${config.authoring.intervalHours}h`,
          )
        : style.dim("off — set [authoring].enabled = true"),
    ),
  );
  const telegram = config.telegram;
  lines.push(
    row(
      "telegram",
      telegram.token
        ? style.green("configured") +
            (telegram.allowedUsers.length === 0
              ? style.yellow(" · pairing mode (no allowed users)")
              : ` · ${telegram.allowedUsers.length} allowed`)
        : style.dim("off — set [telegram].token or OPENARC_TELEGRAM_TOKEN"),
    ),
  );

  if (
    config.model.provider !== "ollama" &&
    (!config.model.apiKey || !config.model.name.trim())
  ) {
    lines.push("");
    lines.push(
      style.yellow(
        "Cloud model is not configured. Set [model].name and [model].api_key " +
          '(or OPENARC_API_KEY), or switch back with [model].provider = "ollama".',
      ),
    );
    console.log(lines.join("\n"));
    return 1;
  }

  lines.push("");
  lines.push(`${style.green("ready")} ${style.dim("· run `openarc` to start chatting")}`);
  console.log(lines.join("\n"));
  return 0;
}
