import { mkdirSync } from "node:fs";
import type { ApprovalGateway, Clock } from "../domain/ports/platform";
import type { ContextPlan } from "../domain/value-objects/SystemBudget";
import type { AgentProfile, HardwareProfile, ModelSpec } from "../domain/entities";
import { ContextAssembler } from "../domain/services/ContextAssembler";
import { ToolPolicy } from "../domain/services/ToolPolicy";
import { loadConfig } from "../adapters/config/TomlConfig";
import { SystemProfiler } from "../adapters/config/SystemProfiler";
import { Database } from "../adapters/persistence/sqlite/Database";
import { SqliteKnowledgeLedger } from "../adapters/persistence/sqlite/SqliteKnowledgeLedger";
import { SqliteLearningStore } from "../adapters/persistence/sqlite/SqliteLearningStore";
import { SqliteMemoryStore } from "../adapters/persistence/sqlite/SqliteMemoryStore";
import { SqliteInstructionStore } from "../adapters/persistence/sqlite/SqliteInstructionStore";
import { SqliteJobStore } from "../adapters/persistence/sqlite/SqliteJobStore";
import { SqliteProfileStore } from "../adapters/persistence/sqlite/SqliteProfileStore";
import { SqliteCreatorProfileStore } from "../adapters/persistence/sqlite/SqliteCreatorProfileStore";
import { SqliteSessionStore, SqliteTraceStore } from "../adapters/persistence/sqlite/SqliteSessionStore";
import { FileAuthoringStore } from "../adapters/persistence/files/FileAuthoringStore";
import {
  assertCloudReady,
  buildChatModel,
  buildEmbedder,
  chooseModelName,
  planFor,
  type ProviderModel,
} from "./models";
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
import { ManageCreatorProfiles } from "../application/use-cases/studio/ManageCreatorProfiles";
import { ManageInstructions } from "../application/use-cases/instructions/ManageInstructions";
import { ManageJobs } from "../application/use-cases/jobs/ManageJobs";
import { ManageSessions } from "../application/use-cases/sessions/ManageSessions";
import { RunJob } from "../application/use-cases/jobs/RunJob";
import { Daemon, type DaemonOptions } from "../application/use-cases/jobs/Daemon";
import { ManageCapabilities } from "../application/use-cases/capabilities/ManageCapabilities";
import { AuthorCapability } from "../application/use-cases/capabilities/AuthorCapability";
import { IdleAuthor } from "../application/use-cases/capabilities/IdleAuthor";
import { profileFrom, type OpenArcConfig } from "../application/config";
import { webTools } from "../adapters/tools/WebTools";
import { fsTools } from "../adapters/tools/FsTools";
import { memoryTools } from "../adapters/tools/MemoryTools";
import { shellTool } from "../adapters/tools/ShellTool";
import { systemTools } from "../adapters/tools/SystemTools";
import { skillTools, proposalTools } from "../adapters/tools/SkillTools";
import { buildAuthoredTool } from "../adapters/tools/AuthoredTools";
import type { Embedder as EmbedderPort } from "../domain/ports/chat";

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
  creatorProfiles: ManageCreatorProfiles;
  instructions: ManageInstructions;
  authoring: ManageCapabilities;
  author: AuthorCapability;
  jobs: ManageJobs;
  sessionBrowser: ManageSessions;
  jobStore: SqliteJobStore;
  runJob: RunJob;
  createDaemon(options?: DaemonOptions): Daemon;
  models: ProviderModel;
  toolbox: InMemoryToolbox;
  agent: HandleUserMessage;
  search: FallbackSearch;
  reader: HttpPageReader;
  setModel(name: string): Promise<void>;
  setApprovals(gateway: ApprovalGateway): void;
  /** Re-reads approved tools and swaps them into the live toolbox. */
  refreshAuthoredTools(): Promise<void>;
  close(): void;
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
  const creatorProfileStore = new SqliteCreatorProfileStore(db);
  const instructionStore = new SqliteInstructionStore(db);
  const jobStore = new SqliteJobStore(db);
  const authoringStore = new FileAuthoringStore(config.paths);
  const seededProfile = await profileStore.ensure(profileFrom(config), clock.now());

  const model = buildChatModel(config);
  const requestedModel = options.model ?? config.model.name;
  const installed = config.model.provider === "ollama" ? await model.listModels() : [];
  const modelName = chooseModelName(config, requestedModel, installed);
  const initialSpec = await model.describe(modelName);
  const initialPlan = planFor(config, hardware, initialSpec);

  let spec = initialSpec;
  let plan = initialPlan;

  const embedderModel = buildEmbedder(config);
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
  const capabilities = new ManageCapabilities({
    store: authoringStore,
    clock,
    maxPending: config.authoring.maxPending,
  });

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
    ...skillTools(capabilities),
    ...proposalTools(capabilities),
  ]) {
    toolbox.register(tool);
  }

  const authoredNames = new Set<string>();
  const refreshAuthoredTools = async (): Promise<void> => {
    for (const name of authoredNames) toolbox.unregister(name);
    authoredNames.clear();
    for (const tool of await capabilities.activeTools()) {
      if (toolbox.has(tool.name)) continue;
      toolbox.register(buildAuthoredTool(tool));
      authoredNames.add(tool.name);
    }
  };
  await refreshAuthoredTools();

  const policy = new ToolPolicy({
    mode: config.tools.approval,
    workspaceRoot: config.paths.workspace,
    networkEnabled: config.tools.network,
  });

  const deps: AgentDeps = {
    chatModel: model,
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
    skills: capabilities,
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
  const creatorProfiles = new ManageCreatorProfiles({
    profiles: creatorProfileStore,
    memory,
    clock,
  });
  const instructions = new ManageInstructions({ instructions: instructionStore, clock });
  const jobs = new ManageJobs({ jobs: jobStore, clock });
  const sessionBrowser = new ManageSessions({ sessions, workspace: config.paths.workspace });
  const runJob = new RunJob({ jobs: jobStore, agent, sessions, clock });
  const author = new AuthorCapability({
    chatModel: model,
    getModel: () => ({ name: deps.modelName, numCtx: deps.numCtx }),
    temperature: config.model.temperature,
    keepAlive: config.model.keepAlive,
    capabilities,
    memory,
    clock,
    maxPending: config.authoring.maxPending,
  });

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
    creatorProfiles,
    instructions,
    authoring: capabilities,
    author,
    jobs,
    sessionBrowser,
    jobStore,
    runJob,
    createDaemon: (options: DaemonOptions = {}) => {
      const log = options.log ?? ((line: string) => console.log(line));
      const idle = new IdleAuthor({
        author,
        store: authoringStore,
        clock,
        options: {
          enabled: config.authoring.enabled,
          idleMinutes: config.authoring.idleMinutes,
          intervalHours: config.authoring.intervalHours,
        },
        log,
      });
      return new Daemon({
        jobs: jobStore,
        runner: runJob,
        clock,
        pollMs: options.pollMs ?? DEFAULT_POLL_MS,
        log,
        sleep: options.sleep ?? abortableSleep,
        idle,
      });
    },
    models: model,
    toolbox,
    agent,
    search,
    reader,
    setModel: async (name: string) => {
      const requested = name.trim();
      let chosen = requested;
      if (config.model.provider === "ollama") {
        const models = await model.listModels();
        chosen = chooseModelName(config, requested, models);
      } else {
        assertCloudReady(config, requested);
      }
      const nextSpec = await model.describe(chosen);
      const nextPlan = planFor(config, hardware, nextSpec);
      spec = nextSpec;
      plan = nextPlan;
      deps.modelName = nextSpec.name;
      deps.numCtx = nextPlan.numCtx;
    },
    setApprovals: (gateway: ApprovalGateway) => {
      deps.approvals = gateway;
    },
    refreshAuthoredTools,
    close: () => {
      db.close();
    },
  };

  return container;
}
