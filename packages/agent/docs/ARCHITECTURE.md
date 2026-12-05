# Architecture

openarc is a Clean Architecture TypeScript app with one hard rule: **the domain never depends on the outside world.** Node, React, SQLite, fetch, and Ollama all live behind ports in the outer layers.

```
┌───────────────────────────────────────────────┐
│ interface/cli      Ink TUI · one-shot · doctor│
│ interface/telegram Telegram bot · approvals   │
├───────────────────────────────────────────────┤
│ composition        container.ts (wiring)      │
├───────────────────────────────────────────────┤
│ adapters           ollama · openai · anthropic │
│                    sqlite · search · reader    │
│                    tools · execution · telegram│
│                    toml · profiler             │
├───────────────────────────────────────────────┤
│ application        HandleUserMessage · config │
├───────────────────────────────────────────────┤
│ domain             entities · services        │
│                    ports · value objects      │
└───────────────────────────────────────────────┘
```

Dependency direction points inward. `domain/` imports nothing but itself.

---

## Layers

### domain

Pure logic and contracts.

| Path | Responsibility |
| --- | --- |
| `entities.ts` | `Message`, `Memory`, `KnowledgeEntry`, `TurnRecord`, `ModelStat`, `AgentProfile`, `Persona`, `InstructionSet`, `Job`, `JobRun`, `ToolCall`, `ModelSpec`, `ContextReport`, … |
| `events.ts` | The `AgentEvent` union the interface renders |
| `errors.ts` | Typed errors (`ConfigError`, `ProviderError`, `ToolError`, `PolicyError`, `StorageError`, `TelegramError`) |
| `ports/chat.ts` | `ChatModel`, `Embedder` |
| `ports/memory.ts` | `MemoryStore`, `KnowledgeLedger`, `KnowledgeHit` |
| `ports/platform.ts` | Search, reader, shell, workspace, sessions, traces, learning, profile, instructions, jobs, approvals, toolbox, clock |
| `ports/telegram.ts` | `TelegramApi`, update/message/callback DTOs, inline buttons |
| `services/GroundingGate.ts` | The 24-hour reuse/refetch decision |
| `services/LearningPolicy.ts` | Feedback deltas, score clamping, trust threshold |
| `services/Cron.ts` | Five-field cron parsing, matching, and next-run calculation |
| `services/ToolPolicy.ts` | Approve/ask/deny for every tool call |
| `services/ContextAssembler.ts` | Token-budgeted prompt construction and compaction |
| `value-objects/Freshness.ts` | TTLs, freshness labels, volatile query detection |
| `value-objects/SystemBudget.ts` | RAM → `num_ctx` planning locally, 32k cap remotely |
| `value-objects/Tokens.ts` | Cheap token estimation and budget shares |

### application

- `HandleUserMessage` is the agent loop. It orchestrates retrieval, grounding, prompt assembly, model streaming, tool execution, memory writes, turn recording, and tracing. It knows only ports.
- `RecordFeedback` applies `/good` and `/bad` to the turn's memories, sources, and model stats exactly once.
- `ManageProfile` owns the editable identity and named personas; seeding happens once from config.
- `ManageInstructions` validates and stores global, agent, and session instruction sets.
- `ManageJobs` validates schedules and owns job CRUD; `RunJob` executes one job as a normal agent turn in a fresh session.
- `Daemon` polls for due jobs, claims each by advancing `next_run_at` before execution, and records every attempt.
- `InMemoryToolbox` registers tools and enforces per-tool timeouts/output caps.
- `config.ts` holds the validated runtime shape and defaults.

### adapters

| Area | Implementation |
| --- | --- |
| `llm/ollama/OllamaChatModel` | Streaming NDJSON `/api/chat`, tool-call parsing, `/api/show` metadata |
| `llm/ollama/OllamaEmbedder` | `/api/embed` with availability check |
| `llm/openai/OpenAiChatModel` | Streaming SSE `/chat/completions`, tool-call deltas, usage, `/models` |
| `llm/openai/OpenAiEmbedder` | Optional OpenAI-compatible `/embeddings` client |
| `llm/anthropic/AnthropicChatModel` | Native streaming Messages API with `tool_use` / `tool_result` blocks |
| `llm/sse.ts` | Shared Server-Sent Events framing and `FetchLike` |
| `persistence/sqlite/Database` | Schema, FTS5 tables/triggers, WAL, meta |
| `persistence/sqlite/SqliteMemoryStore` | FTS5 search, brute-force cosine, recency-weighted ranking |
| `persistence/sqlite/SqliteKnowledgeLedger` | Upsert, TTL-aware search, supersession, confidence adjustment, stale scan |
| `persistence/sqlite/SqliteLearningStore` | Turns, rate-once feedback, model win/loss stats |
| `persistence/sqlite/SqliteProfileStore` | Identity row, persona CRUD, active persona seeding |
| `persistence/sqlite/SqliteInstructionStore` | Scoped instruction CRUD with per-session filtering |
| `persistence/sqlite/SqliteJobStore` | Jobs, due lookup, run history, interrupted-run recovery |
| `persistence/sqlite/SqliteSessionStore` | Messages, channel→session mappings, JSONL/DB trace sink |
| `persistence/files/FileAuthoringStore` | Pending/active skill and tool files, atomic promotion, authoring state |
| `search/DuckDuckGoSearch` | Keyless HTML search with rate-limit detection |
| `search/WikipediaSearch` / `GoogleNewsSearch` | Secondary free providers |
| `search/FallbackSearch` | Ordered merge with per-provider failure isolation |
| `reader/HttpPageReader` | Readability + Turndown, SSRF guard, size/time limits |
| `tools/*` | `defineTool` zod → JSON Schema contracts and the built-in tool set |
| `tools/AuthoredTools` | Declarative `http_get` / `workspace_read` / `template` runtime |
| `tools/SkillTools` | `skill_read`, `skill_propose`, and `tool_propose` |
| `execution/LocalWorkspace` | Sandboxed file operations (glob, grep, read, write, edit) |
| `execution/LocalShellRunner` | `spawn` with scrubbed env, timeout, and kill escalation |
| `config/TomlConfig` | TOML + zod validation, first-run file creation |
| `config/SystemProfiler` | CPU/RAM/OS facts for context planning |
| `telegram/TelegramBotApi` | Bot API client: long polling, send/edit, callback answers, typing actions |

### composition

`container.ts` is the only file that constructs adapters. It:

1. Loads config and profiles hardware.
2. Opens the database and repositories; seeds the identity from config on first run.
3. Builds the configured provider (`composition/models.ts`), chooses a model, and plans `num_ctx` — RAM-aware for Ollama, a 32k cap for cloud.
4. Builds search/reader/workspace/shell adapters.
5. Registers every tool in the toolbox.
6. Constructs `ToolPolicy`, the agent, `RecordFeedback`, `ManageProfile`, `ManageInstructions`, `ManageJobs`, and `RunJob`.
7. Exposes mutable hooks: `setModel`, `setApprovals`, and a `createDaemon()` factory.

### interface

- `App.tsx` — Ink TUI: streaming buffer flushed every 60 ms, `Static` transcript, approval prompt, slash commands for models, memory, feedback, identity/personas, instructions, and jobs.
- `telegram.ts` — `openarc telegram` lifecycle: config/token check, SIGINT/SIGTERM abort, and pairing-mode notice.
- `interface/telegram/` — long-polling bot, allowlist, command router, per-chat session queue, and inline approval gateway.
- `daemon.ts` — foreground/detached daemon lifecycle, PID lock, log file, stop/status, and job CLI output.
- `oneShot.ts` — non-interactive mode; streams deltas to stdout, diagnostics to stderr.
- `doctor.ts` — environment diagnostics used for support and first-run setup.
- `args.ts`, `help.ts`, `style.ts` — CLI plumbing.

---

## A turn, end to end

```
user text
   │
   ▼
SessionStore.recentMessages ──────────────► prior history
   │
   ▼
embed text (optional) ──► MemoryStore.searchByVector ─┐
                       └► MemoryStore.searchByText ───┼─► memories
                                                      │
                       KnowledgeLedger.search ────────┴─► knowledge hits
   │
   ▼
GroundingGate.decide
   ├─ conversational / disabled ─────────────► skip
   ├─ all hits fresh and best ≥ 0.62 ────────► skip (reuse)
   └─ otherwise ─────────────────────────────► search
                                                 │
                          SearchProvider.search ─┤
                          PageReader.read ───────┤
                          KnowledgeLedger.upsert ┤
                          MemoryStore.save ──────┘
   │
   ▼
InstructionStore.listForSession(sessionId) ──► instructions (enabled, priority order)
   │
   ▼
ContextAssembler.assemble
   system = identity + rules + instructions + skills index + <memory> + <evidence>
   history = newest complete turns that fit
   user = current text
   │
   ▼
loop (max_steps)
   ChatModel.chat(stream)
   ├─ text only ──────────────────────────────► final answer
   └─ tool calls
        ToolPolicy.evaluate
        ├─ deny  ─────────────────────────────► error result
        ├─ ask   ─► ApprovalGateway ──────────► approve/deny
        └─ allow ─► Toolbox.run ──────────────► result
        append assistant(tool_calls) + tool(result)
        repeat
   │
   ▼
persist assistant message
MemoryStore.save(episode)
KnowledgeLedger.markUsed
LearningStore.recordTurn(memories + knowledge used)
TraceStore.append(every event)
emit assistant.message + turn.completed(turnId)
```

### Why the loop is bounded

A local 8B model will sometimes call tools forever. `max_steps` (default 6) caps the loop. Hitting the cap produces a clear message instead of a hang.

### Why history is grouped into turns

Dropping a tool result while keeping its call produces an invalid chat template and confuses Ollama. `ContextAssembler.groupTurns` keeps each user turn with its assistant/tool messages and only evicts whole turns.

### Why evidence is untrusted

Web pages and tool output are wrapped in `<evidence>` / `<memory>` blocks and the system prompt explicitly marks them as data. Prompt injection inside a page cannot become an instruction.

---

## Grounding policy

The TTL table is the contract:

| Kind | TTL |
| --- | --- |
| `volatile` | 1 h |
| `web_fact` | 24 h |
| `reference` | 7 d |
| `personal` | ∞ |
| `procedure` | 30 d |

`decideGrounding` skips the web when:

- the query is conversational/operational, or
- every relevant hit is fresh, its confidence is ≥ 0.35, **and** the best score is ≥ 0.62.

Any stale hit forces a re-fetch. Disputed knowledge (confidence below the trust line) also forces a re-fetch with reason `low-confidence`. Fresh hits are still injected as evidence with a human-readable `verified 2h ago` label; stale entries are labelled `STALE`.

Conversational turns receive **no** evidence, even if unrelated fresh knowledge matches — otherwise the model starts citing a page about "hi".

## Feedback and trust

A turn records what it used, so feedback is not a guess:

```
turns(id, session_id, model, user_text, assistant_text,
      memory_ids, knowledge_ids, rating, note, created_at, rated_at)
```

`RecordFeedback` rates the turn at most once (`UPDATE … WHERE rating IS NULL`) and then:

1. Adjusts memory importance/confidence (`MemoryStore.adjust`).
2. Adjusts source confidence (`KnowledgeLedger.adjustConfidence`).
3. Records a win/loss for the producing model.
4. Appends a `feedback` trace event (failures are ignored; the rating still stands).

`LearningPolicy` owns the deltas: good `+0.06/+0.04/+0.05`, bad `−0.15/−0.12/−0.45`. Fetched sources start at 0.75, so one bad rating takes them to 0.30 — under `TRUSTED_CONFIDENCE = 0.35` — and the next relevant turn re-verifies the claim.

---

## Identity and instructions

`profile` is a single row; `personas` are named prompts. The active persona's prompt is what the assembler calls `profile.persona`, so switching personas is one row update plus a live `deps.profile` refresh. `config.toml`'s `[agent]` block seeds both **once**: `SqliteProfileStore.ensure()` creates a `Default` persona on first run and never overwrites later edits. If the active persona row disappears, `ensure()` heals it.

Instructions are additive and scoped:

- `global` and `agent` rows apply everywhere.
- `session` rows apply only when their `session_id` matches the current session.
- Enabled rows are injected in `priority DESC, name` order; the assembler trims them to the system-prompt budget. Disabled rows are never injected.
- Writes go through `ManageInstructions`, which validates scope, requires a session for session scope, and rejects duplicate names within a scope.

Agent-scoped instructions are not tied to a persona or session; they describe this installation's standing rules. Session instructions keep a long-running task specific without polluting future sessions.

---

## Scheduler and unattended runs

A job is a prompt plus a five-field cron expression in local time. `ManageJobs` normalizes and validates the schedule with `Cron.ts`, computes `next_run_at`, and stores it. `RunJob` gives every attempt a fresh `session_id`, so history does not bleed between runs, while memory and knowledge stay global.

`Daemon.start(signal)`:

1. Marks `job_runs` rows left `running` as failed, because a previous process died mid-run.
2. Polls `JobStore.dueAt(now)` every `pollMs` (30 s by default).
3. For each due job, computes the next cron minute, **saves it first**, then executes. Claiming before execution means a crash or a long run cannot schedule the same minute repeatedly.
4. Records a `job_runs` row at start, finishes it with `ok`/`error` and an excerpt of the output, then bumps `run_count` and `last_run_at`.

Missed intervals collapse to one run: the next run is computed from `now`, not from the missed timestamp. Sunday is `0` or `7`, and day-of-month/day-of-week use cron's OR rule when both are restricted.

The daemon is deny-all by construction. `runDaemon()` replaces the approval gateway with one that always denies, and `openarc job run` does the same, so an unattended turn can never write files or run shell commands. TUI `/job run` temporarily installs the same deny gateway and restores the interactive one afterwards.

Lifecycle lives outside the domain in `interface/cli/daemon.ts`: `~/.openarc/openarc.pid` is an exclusive lock (stale files are removed), SIGINT/SIGTERM abort the poll sleep, and `--detach` re-execs the CLI with output appended to `~/.openarc/openarc.log`.

---

## Telegram interface

The bot is a second front end over the same `HandleUserMessage` loop. It uses Bot API **long polling** (`getUpdates`), so there is no webhook, public URL, or inbound port. The poll loop stays responsive while a turn runs: updates are dispatched asynchronously, messages from one chat are serialized through a promise queue, and approval callbacks are handled immediately rather than waiting behind a turn.

Security is layered:

1. Only `private` chats are processed.
2. `[telegram].allowed_users` matches numeric IDs exactly and usernames case-insensitively (with or without `@`). There are no wildcards.
3. An empty allowlist is **pairing mode**: the bot echoes the sender's user ID but refuses to run the agent for anyone.
4. Callback data contains an opaque approval ID; the pending record also stores the originating chat, and a callback from another chat is rejected.
5. The bot process installs a deny-all gateway when it shuts down.

Session routing lives in SQLite, not memory:

```
channel_sessions(channel, channel_key) → session_id
```

The channel is `telegram` and the key is the chat ID. The first message creates a session; `/new` rotates the mapping but keeps global memory and knowledge. A restart therefore resumes the same conversation.

`ApprovalRequest` carries the session ID. `TelegramApprovalGateway` maps that to the chat that started the turn, sends an inline keyboard, and stores the resolver under a short random callback ID. Timeout (default 120 s) resolves as deny. "Always allow" is kept per chat and tool for the process lifetime. Because the gateway is shared by every chat, concurrent conversations cannot resolve each other's prompts.

---

## Model providers

The agent loop depends only on the `ChatModel` port. Three adapters implement it:

| Provider | Transport | Tool calls | Notes |
| --- | --- | --- | --- |
| `ollama` | NDJSON `/api/chat` | `tool_calls` in the message | Local, default, free |
| `openai` | SSE `/v1/chat/completions` | streamed `tool_calls` deltas reassembled by index | Works with any OpenAI-compatible API |
| `anthropic` | SSE `/v1/messages` | `tool_use` blocks plus `input_json_delta` | System prompt is top-level; tool results become `tool_result` blocks |

`composition/models.ts` is the provider factory and owns cloud validation. A non-Ollama provider must have a model name and an API key before the first request; `assertCloudReady` runs at startup and in `setModel`. The default remains `ollama`, so the zero-cost path never touches a paid endpoint.

Context planning differs by provider. Ollama uses real model metadata and local RAM (`planContext`). Cloud providers use `planCloudContext`, which ignores RAM, respects the model window, and applies a 32k cap unless `context_window` is set. This keeps prompts small and token costs predictable.

`ModelMessage` carries both `toolName` (Ollama's result convention) and `toolCallId` (OpenAI/Anthropic correlation). The agent loop sets both, so the same conversation can be replayed through any adapter. The Anthropic adapter additionally groups consecutive tool results into one user message, which is what the Messages API expects.

Embeddings are independent of chat. `[embed].provider` defaults to `ollama`, keeping memory local and free even when the chat model is remote. `OpenAiEmbedder` is the opt-in alternative.

Keys are read from config or the environment and are never logged. HTTP failures become `ProviderError`s with a provider-specific hint (bad key, missing model, rate limit) and never include request headers.

---

## Persistence

Single file, `~/.openarc/openarc.db`, WAL mode.

```
sessions(id, title, created_at, updated_at)
messages(id, session_id, role, content, tool_calls, tool_name, created_at)
channel_sessions(channel, channel_key, session_id, updated_at)
events(seq, session_id, type, payload, created_at)
memories(id, kind, content, importance, confidence, source_url,
         created_at, last_used_at, use_count, session_id, embedding, dims)
memories_fts(content)                       -- external content FTS5
knowledge(id, claim, kind, source_url, source_title, fetched_at,
          verified_at, ttl_seconds, confidence, superseded_by,
          use_count, last_used_at, embedding, dims)
knowledge_fts(claim)                        -- external content FTS5
instructions(id, scope, name, content, priority, enabled, session_id,
            created_at, updated_at)
profile(id=1, agent_name, user_name, active_persona_id, updated_at)
personas(id, name UNIQUE COLLATE NOCASE, prompt, created_at, updated_at)
jobs(id, name UNIQUE COLLATE NOCASE, cron, prompt, enabled,
     created_at, updated_at, last_run_at, next_run_at,
     last_status, last_error, run_count)
job_runs(id, job_id, session_id, started_at, finished_at, status, output, error)
turns(id, session_id, model, user_text, assistant_text, memory_ids,
      knowledge_ids, rating, note, created_at, rated_at)
model_stats(model, ctx, tokens_per_second, tool_pass_rate, tasks, wins, ...)
```

Notes:

- Embeddings are `Float32Array` views over `Uint8Array` BLOBs; `dims` records length.
- Recall score = `0.78 × cosine + 0.14 × importance + 0.08 × recency(half-life 30 d)`.
- `knowledge.superseded_by` forms a chain; superseded rows are excluded from search.
- Traces are written twice: an indexed row in `events` and a JSONL append for offline inspection.
- `jobs.next_run_at` is ISO text and compared lexicographically; `job_runs` is the audit trail, while `jobs.run_count`/`last_run_at` are denormalized for fast listing.
- `channel_sessions` survives restarts, so a Telegram chat keeps its conversation without holding state in the bot process.

---

## Safety invariants

1. **Workspace jail.** `LocalWorkspace.resolvePath` and `ToolPolicy.isInsideWorkspace` both reject anything outside `~/.openarc/workspace`. Two independent checks; a bug in one does not open the door.
2. **SSRF guard.** `HttpPageReader` rejects non-http(s), loopback, `.local`, and RFC1918 hosts before fetching.
3. **Catastrophic shell deny-list.** Enforced even when `approval = "none"`.
4. **Secrets stay home.** Shell env is scrubbed; the system prompt forbids reading the config or printing secrets.
5. **No silent tool failure.** Failures become short `ok: false` results the model can adapt to.
6. **Time and size boxes.** Every tool has `timeoutMs` and `maxOutputChars`; HTTP calls have their own abort timeouts; oversized files are refused with advice to use `grep`/`head`.
7. **Unattended means unattended.** The daemon and `openarc job run` force deny-all approvals, and TUI `/job run` temporarily does the same. A scheduled job cannot write files or shell out.
8. **Remote chat is still local.** The Telegram bot accepts only allowlisted DMs. Tools, memory, model, and database remain on the machine; no message content is sent anywhere except Telegram itself and the same web tools the CLI uses. Approval callbacks are bound to the originating chat and expire into deny.
9. **Authored capabilities are inert until approved.** Drafts live in `skills/pending` and `tools/pending` and are never read by the live index or toolbox. Approval is an explicit manager action that moves the file and sets `status: active`. Authored tools are declarative only: `http_get` re-checks HTTPS, credentials, and private/loopback hosts at execution time; `workspace_read` re-resolves the final path against the workspace; `template` only substitutes arguments. Generated code is never evaluated. Authored names cannot shadow built-ins.

---

## Capability authoring

P9 adds a small, inspectable self-extension loop on top of the existing turn pipeline:

```
AuthorCapability.propose
  ├─ pending count >= max_pending ──────────────► skip
  ├─ model returns {"skip": "..."} ─────────────► skip, nothing saved
  ├─ {"skill": {...}} ─► ManageCapabilities.proposeSkill ─► skills/pending/<name>.md
  └─ {"tool":  {...}} ─► ManageCapabilities.proposeTool  ─► tools/pending/<name>.json
                                                                   │
                                             explicit approve ─────┤
                                                                   ▼
                                                        active skill/tool
```

- `IdleAuthor` runs only after the scheduler has been quiet for `idle_minutes`, at most once per `interval_hours`. It writes `authoring.json` **before** the model call, so crashes cannot spin.
- The active skill index is loaded per turn (`SkillCatalog.index()`), which makes approval visible immediately without restarting a session.
- `refreshAuthoredTools()` re-reads approved tools and swaps them into the in-memory `Toolbox`; removing or disabling a tool unregisters it.
- Authored tool arguments are validated against a small JSON-Schema subset (`type`, `enum`, `required`, `maxLength`, `additionalProperties`), independent of the model.
- The authoring request asks Ollama for `format: "json"`, so the proposal is syntactically valid even on small models. A proposal that merely repeats the example placeholders is discarded instead of being saved.

---

## Extension points

- **New tool:** implement `Tool` or call `defineTool({...})`, then register it in `composition/container.ts`. Permissions decide the approval path automatically.
- **New model provider:** implement `ChatModel`/`Embedder` and swap it in the container. The agent does not know Ollama exists.
- **New search provider:** implement `SearchProvider` and add it to `FallbackSearch`.
- **New interface:** consume `HandleUserMessage.execute()`; it is an `AsyncGenerator<AgentEvent>`. `interface/telegram/TelegramBot.ts` shows the long-poll/queue pattern and `interface/cli/daemon.ts` shows the unattended pattern. Call `RecordFeedback.execute()` with the session or turn ID to expose ratings on any surface.
- **New schedule or trigger:** `JobStore` is the port and `Daemon` is the loop. A webhook or file watcher can reuse `RunJob` without touching the agent.
- **New feedback policy:** change the deltas in `domain/services/LearningPolicy.ts`; trust, clamping, and the grounding gate follow automatically.
- **Instructions:** add a scope or loader by extending `InstructionStore` and `ContextAssembler`.
- **New authored-tool kind:** extend `AuthoredToolKind`, validate it in `ManageCapabilities.normaliseSpec`, and execute it in `AuthoredTools.ts`. Keep the kind declarative; never add an `eval` or shell kind.
- **New capability storage:** implement `AuthoringStore`. The file-backed adapter is one choice; a Git-backed or encrypted store can plug in without changing the managers.
- **New authoring trigger:** `IdleAuthor.maybeRun(now, lastActivity)` is independent of the daemon loop. A CLI command, webhook, or file watcher can call it or call `AuthorCapability.propose()` directly.
- **Alternative vector index:** swap `SqliteMemoryStore.searchByVector` for `sqlite-vec` without touching the port.

---

## Deliberate non-goals (for now)

- Multi-agent orchestration. One agent, one loop, fewer failure modes.
- A graph/chain framework. The loop is ~200 lines and readable.
- Storing raw web pages forever. Knowledge is a claim + source + TTL, not a crawl archive.
- Background embedding of every message. Episodes are embedded, but recall degrades gracefully to FTS5.
