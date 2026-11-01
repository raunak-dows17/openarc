# openarc

A local-first AI agent that runs entirely on your machine. No account, no API bill, no telemetry. It chats over [Ollama](https://ollama.com), searches the free web, remembers what it learns, and only answers facts it can point at.

```
❯ what is the latest node lts?
  … memory is older than its TTL, verifying on the web
  … grounded in 2 sources

Node 26 is the current LTS [1]. Node 24 remains in maintenance until April 2028 [2].

  sources: [1] https://nodejs.org/...  [2] https://github.com/nodejs/release
```

---

## Why this exists

Most "AI agents" are a thin wrapper around a paid API that happily invents facts from months-old training data. openarc takes the opposite stance:

- **Local by default.** The model runs in Ollama on your hardware. Your conversations never leave the machine unless a tool explicitly fetches a URL.
- **Evidence over vibes.** Facts must come from a fetched source or from memory, and answers carry citations. Anything without support is marked `[unverified]`.
- **Freshness is explicit.** Saved knowledge has a TTL. Reuse it while it is young; re-fetch when it is old. A 24-hour-old web fact is reused; a 25-hour-old one is verified again.
- **Small context, big memory.** Instead of stuffing a 128k window, openarc sizes the context to your RAM and retrieves only the relevant memories and evidence.
- **Zero-cost baseline.** DuckDuckGo HTML search, Wikipedia, Google News RSS, and direct page reads. No API keys.

## Requirements

- Node **>= 22.13** (built and tested on Node 26) and **pnpm**
- [Ollama](https://ollama.com) running locally
- ~6 GB of disk for a good 8B model

```bash
ollama serve
ollama pull qwen3:8b
ollama pull nomic-embed-text   # optional, enables vector memory
```

## Quick start

```bash
pnpm install
pnpm doctor        # verifies Ollama, RAM, search, and the database
pnpm start         # opens the Ink TUI
```

One-shot, scriptable mode:

```bash
pnpm start -- -p "summarize what changed in Node 26"
# or, after `pnpm link --global`:
openarc -p "summarize what changed in Node 26"
```

### CLI

```
openarc                        start the TUI
openarc -p "question"          one-shot answer to stdout
openarc --rate good -s <id>    rate the last turn in a session
openarc doctor                 diagnose Ollama, RAM, search, memory
openarc -m qwen3:0.6b          use a specific installed model
openarc -s <session-id>        continue a session
```

Inside the TUI: `/help`, `/model <name>`, `/models`, `/memory`, `/sources`, `/context`, `/good [note]`, `/bad [note]`, `/stats`, `/new`, `/exit`.

Rate a turn as soon as it finishes to teach openarc. Feedback is applied once per turn, adjusts how strongly the memories and sources behind that answer are recalled, and records which model produced a good answer. A `bad` rating drops the cited sources below the trust line, so the next relevant question re-verifies them on the web instead of repeating the same claim.

## Configuration

Created on first run at `~/.openarc/config.toml`:

```toml
[agent]
name = "Arc"
user_name = ""
persona = "a calm, precise local agent who prefers evidence over vibes."

[model]
provider = "ollama"
name = ""                 # empty = auto-pick the best installed model
base_url = "http://127.0.0.1:11434"
temperature = 0.4
context_window = 0        # 0 = size from RAM + KV cache
max_steps = 6
keep_alive = "5m"

[embed]
enabled = true
model = "nomic-embed-text"

[grounding]
enabled = true
results = 5
max_pages = 2

[tools]
approval = "dangerous"    # "dangerous" | "all" | "none"
network = true
shell_timeout_ms = 30000

[ui]
compact = false
```

Environment overrides:

| Variable | Purpose |
| --- | --- |
| `OPENARC_HOME` | Move the whole data directory (config, DB, workspace, traces) |
| `OPENARC_MODEL` | Override the model name |
| `OPENARC_BASE_URL` | Point at a different Ollama endpoint |
| `OPENARC_AUTO_APPROVE=1` | Auto-approve tool calls in one-shot mode (use with care) |

Data lives in `~/.openarc/`:

```
openarc.db      sessions, memories, knowledge, turns, events
workspace/      the only directory file tools can touch
traces/         JSONL event logs per session
skills/         reserved for self-authored skills
instructions/   reserved for instruction sets
```

## How grounding works

Every turn runs the same decision:

1. **Retrieve.** Keyword (FTS5) + vector search over memories and knowledge.
2. **Decide.** If the query is conversational or operational, skip the web. If every relevant knowledge entry is fresh and trusted and the best hit scores ≥ 0.62, reuse it. Otherwise search.
3. **Fetch.** DuckDuckGo → Google News → Wikipedia fallback, then Readability extraction of the top pages.
4. **Store.** Pages become knowledge entries with a TTL and memories with embeddings.
5. **Answer.** The prompt contains numbered `<evidence>` blocks with freshness labels. The model must cite them or admit uncertainty.

TTLs by knowledge kind:

| Kind | TTL | Used for |
| --- | --- | --- |
| `volatile` | 1 hour | news, prices, releases, "latest", weather |
| `web_fact` | 24 hours | general web facts |
| `reference` | 7 days | docs, definitions |
| `personal` | forever | things the user told us |
| `procedure` | 30 days | learned workflows |

## Context sizing

`num_ctx` is derived from real model metadata (`/api/show`), not guessed:

```
reserved      = 4 GB OS + 1.5 GB app + 0.45 GB embedder + 1 GB safety
available     = RAM − reserved − model weights
kv_per_token  = 2 × layers × kv_heads × head_dim × 2 bytes
num_ctx       = min(available / kv_per_token, model_max, RAM-tier cap)
```

The tier caps are 4k (<12 GB), 8k (<24 GB), 16k (<48 GB), 32k (≥48 GB), floored at 2k. On a 16 GB M4 with `qwen3:8b` that yields **8192 tokens** with ~4.2 GB of headroom. `openarc doctor` prints the full rationale.

When history does not fit, the oldest complete turns are dropped and the model gets a `<compaction>` note rather than a broken tool-call sequence.

## Tools

| Tool | Permission | Approval |
| --- | --- | --- |
| `web_search` | network | auto |
| `web_open` | network | auto (public URLs only) |
| `fs_read`, `fs_glob`, `fs_grep` | read | auto |
| `fs_write`, `fs_edit` | write | **ask** |
| `shell_run` | shell | **ask** |
| `memory_remember`, `memory_recall` | memory | auto |
| `time_now` | read | auto |

Safety rules enforced in code, not in the prompt:

- Writes must resolve inside `~/.openarc/workspace`; path traversal is denied.
- `web_open` refuses loopback and private IP ranges (SSRF guard).
- Shell calls are denied outright for `sudo`, `mkfs`, `dd if=`, disk erasure, shutdown, fork bombs, and `rm -rf /|~|$HOME` — even with approvals disabled.
- Shell environments are scrubbed of anything matching `KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH`.
- Tool output is truncated and time-boxed; a failure returns a short error, never a stack trace.

## Memory model

One SQLite file (`node:sqlite`), WAL mode, no external services:

- `memories` — episodes, facts, preferences, insights; FTS5 index + `Float32Array` BLOBs.
- `knowledge` — claims with `source_url`, `verified_at`, `ttl_seconds`, supersession chains.
- `turns` — every completed exchange with the memory and knowledge IDs it used, plus its rating.
- `sessions` / `messages` / `events` — conversation history and an append-only trace.
- Vector recall is brute-force cosine over BLOBs (fast enough for tens of thousands of entries). `sqlite-vec` is a future optimization.

Embeddings are optional. Without `nomic-embed-text`, openarc falls back to FTS5 keyword search and everything still works.

## Learning from feedback

Every completed turn is persisted with the memories and sources it leaned on. `/good` and `/bad` apply a fixed policy exactly once:

| Signal | Memory importance | Memory confidence | Source confidence | Model record |
| --- | --- | --- | --- | --- |
| `good` | +0.06 | +0.04 | +0.05 | win |
| `bad` | −0.15 | −0.12 | −0.45 | loss |

Source confidence starts at 0.75 and trust is 0.35, so one `bad` rating is enough to dispute a source. The next relevant question sees `low-confidence` from the grounding gate and re-fetches the web rather than reusing the claim. Scores are clamped to `[0.02, 1]`, and `/stats` shows feedback totals, memory/knowledge counts, and each model's good-answer rate.

## Architecture

Strict dependency direction: `domain ← application ← adapters ← composition`. The domain has no imports from Node, React, or SQLite.

```
src/
  domain/          entities, events, errors, ports, services, value objects
  application/     config, agent loop, toolbox
  adapters/        ollama, sqlite, search, reader, tools, execution, toml
  composition/     container.ts — the only place everything is wired
  interface/cli/   Ink TUI, one-shot mode, doctor, args
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the turn sequence, port contracts, and extension points.

## Development

```bash
pnpm typecheck     # tsc --noEmit
pnpm test          # vitest, 63 tests
pnpm test:watch
pnpm doctor
```

The test suite covers freshness/TTL logic, the grounding gate, feedback policy, context budgeting, the full agent loop (with fake models and tools), tool policy, and the SQLite repositories.

## Status and roadmap

Working today:

- Local chat with streaming, tool calls, and step limits
- 24-hour grounding policy with citations and staleness labels
- Feedback-driven learning: good/bad ratings adjust recall, dispute sources, and rank models
- SQLite memory + knowledge ledger + traces
- Web search and page reading with fallbacks
- File, shell, memory, and time tools with an approval policy
- Ink TUI and one-shot CLI

Not built yet:

- Editable personas and multiple instruction sets
- Always-on daemon with cron jobs
- Telegram interface
- Optional cloud models (OpenAI-compatible + native Anthropic)
- Agent-authored skills and tools during idle time (with approval)

## License

MIT.
