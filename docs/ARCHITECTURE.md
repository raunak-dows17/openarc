# Architecture

openarc is a Clean Architecture TypeScript app with one hard rule: **the domain never depends on the outside world.** Node, React, SQLite, fetch, and Ollama all live behind ports in the outer layers.

```
┌───────────────────────────────────────────────┐
│ interface/cli      Ink TUI · one-shot · doctor│
├───────────────────────────────────────────────┤
│ composition        container.ts (wiring)      │
├───────────────────────────────────────────────┤
│ adapters           ollama · sqlite · search   │
│                    reader · tools · execution │
│                    toml · profiler            │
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
| `entities.ts` | `Message`, `Memory`, `KnowledgeEntry`, `TurnRecord`, `ModelStat`, `ToolCall`, `ModelSpec`, `ContextReport`, … |
| `events.ts` | The `AgentEvent` union the interface renders |
| `errors.ts` | Typed errors (`ConfigError`, `ProviderError`, `ToolError`, `PolicyError`, `StorageError`) |
| `ports/chat.ts` | `ChatModel`, `Embedder` |
| `ports/memory.ts` | `MemoryStore`, `KnowledgeLedger`, `KnowledgeHit` |
| `ports/platform.ts` | Search, reader, shell, workspace, sessions, traces, learning, approvals, toolbox, clock |
| `services/GroundingGate.ts` | The 24-hour reuse/refetch decision |
| `services/LearningPolicy.ts` | Feedback deltas, score clamping, trust threshold |
| `services/ToolPolicy.ts` | Approve/ask/deny for every tool call |
| `services/ContextAssembler.ts` | Token-budgeted prompt construction and compaction |
| `value-objects/Freshness.ts` | TTLs, freshness labels, volatile query detection |
| `value-objects/SystemBudget.ts` | RAM → `num_ctx` planning from real model metadata |
| `value-objects/Tokens.ts` | Cheap token estimation and budget shares |

### application

- `HandleUserMessage` is the agent loop. It orchestrates retrieval, grounding, prompt assembly, model streaming, tool execution, memory writes, turn recording, and tracing. It knows only ports.
- `RecordFeedback` applies `/good` and `/bad` to the turn's memories, sources, and model stats exactly once.
- `InMemoryToolbox` registers tools and enforces per-tool timeouts/output caps.
- `config.ts` holds the validated runtime shape and defaults.

### adapters

| Area | Implementation |
| --- | --- |
| `llm/ollama/OllamaChatModel` | Streaming NDJSON `/api/chat`, tool-call parsing, `/api/show` metadata |
| `llm/ollama/OllamaEmbedder` | `/api/embed` with availability check |
| `persistence/sqlite/Database` | Schema, FTS5 tables/triggers, WAL, meta |
| `persistence/sqlite/SqliteMemoryStore` | FTS5 search, brute-force cosine, recency-weighted ranking |
| `persistence/sqlite/SqliteKnowledgeLedger` | Upsert, TTL-aware search, supersession, confidence adjustment, stale scan |
| `persistence/sqlite/SqliteLearningStore` | Turns, rate-once feedback, model win/loss stats |
| `persistence/sqlite/SqliteSessionStore` | Messages + JSONL/DB trace sink |
| `search/DuckDuckGoSearch` | Keyless HTML search with rate-limit detection |
| `search/WikipediaSearch` / `GoogleNewsSearch` | Secondary free providers |
| `search/FallbackSearch` | Ordered merge with per-provider failure isolation |
| `reader/HttpPageReader` | Readability + Turndown, SSRF guard, size/time limits |
| `tools/*` | `defineTool` zod → JSON Schema contracts and the built-in tool set |
| `execution/LocalWorkspace` | Sandboxed file operations (glob, grep, read, write, edit) |
| `execution/LocalShellRunner` | `spawn` with scrubbed env, timeout, and kill escalation |
| `config/TomlConfig` | TOML + zod validation, first-run file creation |
| `config/SystemProfiler` | CPU/RAM/OS facts for context planning |

### composition

`container.ts` is the only file that constructs adapters. It:

1. Loads config and profiles hardware.
2. Opens the database and repositories.
3. Lists installed models, picks one, and plans `num_ctx`.
4. Builds search/reader/workspace/shell adapters.
5. Registers every tool in the toolbox.
6. Constructs `ToolPolicy`, the agent, and the `RecordFeedback` use case.
7. Exposes mutable hooks: `setModel`, `setApprovals`, `setProfile`.

### interface

- `App.tsx` — Ink TUI: streaming buffer flushed every 60 ms, `Static` transcript, approval prompt, slash commands including `/good`, `/bad`, and `/stats`.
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
ContextAssembler.assemble
   system = identity + rules + instructions + skills + <memory> + <evidence>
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

## Persistence

Single file, `~/.openarc/openarc.db`, WAL mode.

```
sessions(id, title, created_at, updated_at)
messages(id, session_id, role, content, tool_calls, tool_name, created_at)
events(seq, session_id, type, payload, created_at)
memories(id, kind, content, importance, confidence, source_url,
         created_at, last_used_at, use_count, session_id, embedding, dims)
memories_fts(content)                       -- external content FTS5
knowledge(id, claim, kind, source_url, source_title, fetched_at,
          verified_at, ttl_seconds, confidence, superseded_by,
          use_count, last_used_at, embedding, dims)
knowledge_fts(claim)                        -- external content FTS5
instructions(id, scope, name, content, priority, enabled, ...)
turns(id, session_id, model, user_text, assistant_text, memory_ids,
      knowledge_ids, rating, note, created_at, rated_at)
model_stats(model, ctx, tokens_per_second, tool_pass_rate, tasks, wins, ...)
```

Notes:

- Embeddings are `Float32Array` views over `Uint8Array` BLOBs; `dims` records length.
- Recall score = `0.78 × cosine + 0.14 × importance + 0.08 × recency(half-life 30 d)`.
- `knowledge.superseded_by` forms a chain; superseded rows are excluded from search.
- Traces are written twice: an indexed row in `events` and a JSONL append for offline inspection.

---

## Safety invariants

1. **Workspace jail.** `LocalWorkspace.resolvePath` and `ToolPolicy.isInsideWorkspace` both reject anything outside `~/.openarc/workspace`. Two independent checks; a bug in one does not open the door.
2. **SSRF guard.** `HttpPageReader` rejects non-http(s), loopback, `.local`, and RFC1918 hosts before fetching.
3. **Catastrophic shell deny-list.** Enforced even when `approval = "none"`.
4. **Secrets stay home.** Shell env is scrubbed; the system prompt forbids reading the config or printing secrets.
5. **No silent tool failure.** Failures become short `ok: false` results the model can adapt to.
6. **Time and size boxes.** Every tool has `timeoutMs` and `maxOutputChars`; HTTP calls have their own abort timeouts; oversized files are refused with advice to use `grep`/`head`.

---

## Extension points

- **New tool:** implement `Tool` or call `defineTool({...})`, then register it in `composition/container.ts`. Permissions decide the approval path automatically.
- **New model provider:** implement `ChatModel`/`Embedder` and swap it in the container. The agent does not know Ollama exists.
- **New search provider:** implement `SearchProvider` and add it to `FallbackSearch`.
- **New interface:** consume `HandleUserMessage.execute()`; it is an `AsyncGenerator<AgentEvent>`, so a daemon or Telegram bot needs no domain changes. Call `RecordFeedback.execute()` with the session or turn ID to expose ratings on any surface.
- **New feedback policy:** change the deltas in `domain/services/LearningPolicy.ts`; trust, clamping, and the grounding gate follow automatically.
- **Instructions and skills:** the ports and prompt sections already exist; `loadInstructions()` is the stub to fill in P5.
- **Alternative vector index:** swap `SqliteMemoryStore.searchByVector` for `sqlite-vec` without touching the port.

---

## Deliberate non-goals (for now)

- Multi-agent orchestration. One agent, one loop, fewer failure modes.
- A graph/chain framework. The loop is ~200 lines and readable.
- Storing raw web pages forever. Knowledge is a claim + source + TTL, not a crawl archive.
- Background embedding of every message. Episodes are embedded, but recall degrades gracefully to FTS5.
