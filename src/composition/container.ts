import { mkdirSync } from "node:fs";
import type { ApprovalGateway, Clock } from "../domain/ports/platform";
import type { ContextPlan } from "../domain/value-objects/SystemBudget";
import type { AgentProfile, HardwareProfile, ModelSpec } from "../domain/entities";
import { planContext } from "../domain/value-objects/SystemBudget";
import { ContextAssembler } from "../domain/services/ContextAssembler";
import { ToolPolicy } from "../domain/services/ToolPolicy";
import { ConfigError, ProviderError } from "../domain/errors";
import { loadConfig } from "../adapters/config/TomlConfig";
import { SystemProfiler } from "../adapters/config/SystemProfiler";
import { Database } from "../adapters/persistence/sqlite/Database";
import { SqliteKnowledgeLedger } from "../adapters/persistence/sqlite/SqliteKnowledgeLedger";
import { SqliteLearningStore } from "../adapters/persistence/sqlite/SqliteLearningStore";
import { SqliteMemoryStore } from "../adapters/persistence/sqlite/SqliteMemoryStore";
import { SqliteInstructionStore } from "../adapters/persistence/sqlite/SqliteInstructionStore";
import { SqliteJobStore } from "../adapters/persistence/sqlite/SqliteJobStore";
import { SqliteProfileStore } from "../adapters/persistence/sqlite/SqliteProfileStore";
import { SqliteSessionStore, SqliteTraceStore } from "../adapters/persistence/sqlite/SqliteSessionStore";
import { OllamaChatModel } from "../adapters/llm/ollama/OllamaChatModel";
import { OllamaEmbedder } from "../adapters/llm/ollama/OllamaEmbedder";
import { DuckDuckGoSearch } from "../adapters/search/DuckDuckGoSearch";
import { FallbackSearch } from "../adapters/search/FallbackSearch";
import { GoogleNewsSearch, WikipediaSearch } from "../adapters/search/WikipediaSearch";
import { HttpPageReader } from "../adapters/reader/HttpPageReader";
import { LocalWorkspace } from "../adapters/execution/LocalWorkspace";
import { LocalShellRunner } from "../adapters/execution/LocalShellRunner";
import { InMemoryToolbox } from "../application/tools/InMemoryToolbox";
import { HandleUserMessage, type AgentDeps } from "../application/use-cases/chat/HandleUserMessage";
import { RecordFeedback } from "../application/use-cases/learning/RecordFeedback";
import { ManageProfile } from "../application/use-cases/profile/ManageProfile";
import { ManageInstructions } from "../application/use-cases/instructions/ManageInstructions";
import { ManageJobs } from "../application/use-cases/jobs/ManageJobs";
import { RunJob } from "../application/use-cases/jobs/RunJob";
import { Daemon, type DaemonOptions } from "../application/use-cases/jobs/Daemon";
import { profileFrom, type OpenArcConfig } from "../application/config";
import { webTools } from "../adapters/tools/WebTools";
import { fsTools } from "../adapters/tools/FsTools";
import { memoryTools } from "../adapters/tools/MemoryTools";
import { shellTool } from "../adapters/tools/ShellTool";
import { systemTools } from "../adapters/tools/SystemTools";
import type { Embedder as EmbedderPort } from "../domain/ports/chat";

const PREFERRED_MODELS = [
  "qwen3:8b",
  "qwen3:4b",
  "llama3.1:8b",
  "gemma3:4b",
  "qwen2.5-coder:7b",
  "qwen3:0.6b",
];

const clock: Clock = { now: () => new Date() };

const denyAll: ApprovalGateway = {
  request: async () => "deny",
};

const DEFAULT_POLL_MS = 30_000;

/** Sleeps for `ms`, but wakes immediately when the daemon is aborted. */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

export interface ContainerOptions {
  model?: string;
  home?: string;
}

export interface OpenArc {
  config: OpenArcConfig;
  hardware: HardwareProfile;
  get modelName(): string;
  get spec(): ModelSpec;
  get plan(): ContextPlan;
  get embedderReady(): boolean;
  get profile(): AgentProfile;
  db: Database;
  memory: SqliteMemoryStore;
  knowledge: SqliteKnowledgeLedger;
  sessions: SqliteSessionStore;
  storage: SqliteTraceStore;
  learning: SqliteLearningStore;
  feedback: RecordFeedback;
  profiles: ManageProfile;
  instructions: ManageInstructions;
  jobs: ManageJobs;
  jobStore: SqliteJobStore;
  runJob: RunJob;
  createDaemon(options?: DaemonOptions): Daemon;
  ollama: OllamaChatModel;
  toolbox: InMemoryToolbox;
  agent: HandleUserMessage;
  search: FallbackSearch;
  reader: HttpPageReader;
  setModel(name: string): Promise<void>;
  setApprovals(gateway: ApprovalGateway): void;
  close(): void;
}

function chooseModel(
  requested: string,
  installed: Array<{ name: string; sizeBytes: number }>,
): string {
  if (installed.length === 0) {
    throw new ConfigError(
      "No Ollama models are installed.",
      "Run `ollama pull qwen3:8b` (about 5 GB), then try again.",
    );
  }

  if (requested) {
    const found =
      installed.find((model) => model.name === requested) ??
      installed.find((model) => model.name === `${requested}:latest`) ??
      installed.find((model) => model.name.startsWith(`${requested}:`));
    if (found) return found.name;
    throw new ConfigError(
      `Model "${requested}" is not installed.`,
      `Installed: ${installed.map((model) => model.name).join(", ")}. Run \`ollama pull ${requested}\`.`,
    );
  }

  for (const name of PREFERRED_MODELS) {
    const found =
      installed.find((model) => model.name === name) ??
      installed.find((model) => model.name.startsWith(`${name.split(":")[0]}:`));
    if (found) return found.name;
  }

  const first = installed[0];
  if (!first) throw new ConfigError("No Ollama models are installed.");
  return first.name;
}

export async function createContainer(options: ContainerOptions = {}): Promise<OpenArc> {
  const config = loadConfig(options.home);
  const hardware = new SystemProfiler().profile();

  for (const dir of [config.paths.workspace, config.paths.traces]) {
    mkdirSync(dir, { recursive: true });
  }

  const db = new Database(config.paths.db);
  const memory = new SqliteMemoryStore(db);
  const knowledge = new SqliteKnowledgeLedger(db);
  const sessions = new SqliteSessionStore(db);
  const storage = new SqliteTraceStore(db, config.paths.traces);
  const learning = new SqliteLearningStore(db);
  const profileStore = new SqliteProfileStore(db);
  const instructionStore = new SqliteInstructionStore(db);
  const jobStore = new SqliteJobStore(db);
  const seededProfile = await profileStore.ensure(profileFrom(config), clock.now());

  const ollama = new OllamaChatModel(config.model.baseUrl);
  const installed = await ollama.listModels();
  const modelName = chooseModel(options.model ?? config.model.name, installed);
  const initialSpec = await ollama.describe(modelName);
  const initialPlan = planContext(hardware, initialSpec, config.model.contextWindow);

  let spec = initialSpec;
  let plan = initialPlan;

  const embedderModel = new OllamaEmbedder(config.model.baseUrl, config.embed.model);
  const embedderReady = config.embed.enabled ? await embedderModel.available() : false;
  const embedder: EmbedderPort | null = embedderReady ? embedderModel : null;

  const search = new FallbackSearch([
    new DuckDuckGoSearch(),
    new GoogleNewsSearch(),
    new WikipediaSearch(),
  ]);
  const reader = new HttpPageReader();
  const workspace = new LocalWorkspace(config.paths.workspace);
  const shell = new LocalShellRunner();

  const toolbox = new InMemoryToolbox();
  for (const tool of [
    ...systemTools(),
    ...webTools({ search, reader }),
    ...fsTools({ workspace }),
    ...memoryTools({ memory, embedder, clock }),
    ...shellTool({
      shell,
      workspaceRoot: config.paths.workspace,
      defaultTimeoutMs: config.tools.shellTimeoutMs,
    }),
  ]) {
    toolbox.register(tool);
  }

  const policy = new ToolPolicy({
    mode: config.tools.approval,
    workspaceRoot: config.paths.workspace,
    networkEnabled: config.tools.network,
  });

  const deps: AgentDeps = {
    chatModel: ollama,
    embedder,
    memory,
    knowledge,
    search,
    reader,
    toolbox,
    policy,
    assembler: new ContextAssembler(),
    sessions,
    trace: storage,
    learning,
    instructions: instructionStore,
    approvals: denyAll,
    clock,
    config,
    profile: seededProfile.profile,
    modelName,
    numCtx: plan.numCtx,
  };

  const agent = new HandleUserMessage(deps);
  const feedback = new RecordFeedback({
    learning,
    memory,
    knowledge,
    trace: storage,
    clock,
  });
  const profiles = new ManageProfile({
    profiles: profileStore,
    clock,
    apply: (profile) => {
      deps.profile = profile;
    },
  });
  const instructions = new ManageInstructions({ instructions: instructionStore, clock });
  const jobs = new ManageJobs({ jobs: jobStore, clock });
  const runJob = new RunJob({ jobs: jobStore, agent, sessions, clock });

  const container: OpenArc = {
    config,
    hardware,
    get modelName() {
      return deps.modelName;
    },
    get spec() {
      return spec;
    },
    get plan() {
      return plan;
    },
    get embedderReady() {
      return embedder !== null;
    },
    get profile() {
      return deps.profile;
    },
    db,
    memory,
    knowledge,
    sessions,
    storage,
    learning,
    feedback,
    profiles,
    instructions,
    jobs,
    jobStore,
    runJob,
    createDaemon: (options: DaemonOptions = {}) =>
      new Daemon({
        jobs: jobStore,
        runner: runJob,
        clock,
        pollMs: options.pollMs ?? DEFAULT_POLL_MS,
        log: options.log ?? ((line: string) => console.log(line)),
        sleep: options.sleep ?? abortableSleep,
      }),
    ollama,
    toolbox,
    agent,
    search,
    reader,
    setModel: async (name: string) => {
      const models = await ollama.listModels();
      const chosen = chooseModel(name, models);
      const nextSpec = await ollama.describe(chosen);
      const nextPlan = planContext(hardware, nextSpec, config.model.contextWindow);
      spec = nextSpec;
      plan = nextPlan;
      deps.modelName = nextSpec.name;
      deps.numCtx = nextPlan.numCtx;
    },
    setApprovals: (gateway: ApprovalGateway) => {
      deps.approvals = gateway;
    },
    close: () => {
      db.close();
    },
  };

  return container;
}
