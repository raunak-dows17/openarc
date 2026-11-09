# openarc

A local-first AI agent that runs entirely on your machine by default. No account, no API bill, no telemetry. It chats over [Ollama](https://ollama.com), searches the free web, remembers what it learns, and only answers facts it can point at. When you want a stronger model, you can opt into an OpenAI-compatible or Anthropic endpoint without changing anything else.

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
openarc logo                   show the OpenArc reactor mark
openarc -p "question"          one-shot answer to stdout
openarc --rate good -s <id>    rate the last turn in a session
openarc doctor                 diagnose the model, RAM, search, and memory
openarc -m qwen3:0.6b          use a specific installed or cloud model
openarc -s <session-id>        continue a session
openarc jobs                   list scheduled jobs
openarc job add <name> --cron "0 9 * * 1-5" --prompt "..."
openarc job on|off|rm|run|runs <name>
openarc daemon [--detach] [--poll <seconds>]
openarc daemon status|stop
openarc telegram               answer in Telegram DMs
openarc skills | tools         list approved and pending capabilities
openarc skill|tool approve|reject|on|off|rm <name>
openarc author                 draft one skill or tool now
```

Inside the TUI: `/help`, `/view <name>`, `/theme <name>`, `/compact`, `/model <name>`, `/models`, `/memory`, `/sources`, `/context`, `/good [note]`, `/bad [note]`, `/stats`, `/profile`, `/name <text>`, `/callme <text>`, `/personas`, `/persona`, `/instructions`, `/instruction`, `/jobs`, `/job`, `/studio`, `/skills`, `/skill`, `/tools`, `/tool`, `/author`, `/new`, `/clear`, `/logo`, `/exit`.

### The workspace

The TUI is a full-screen workspace, not a single prompt line. It opens into the alternate screen when the terminal is large enough and falls back to an inline, compact layout on short terminals or when `[ui].compact = true`. `^1`–`^7` jump between views; `tab` cycles focus through the composer, the active view, and the sidebar.

```
╭──────────────────────────────────────────────────────────────────────────────╮
│ ● OPENARC  Chat                                   ollama · qwen3:8b  ● ready │
│ Arc · local-first intelligence                          ctx ▰▰▰▱▱▱▱▱ 3.1k/8k │
╰──────────────────────────────────────────────────────────────────────────────╯

╭─ WORKSPACE ─────────╮  ◆ Chat  ▤ Sessions  ◈ Memory  ◷ Jobs  ◇ Skills  ▣ Studio  ▥ Stats
│   1 ◆ Chat          │
│   2 ▤ Sessions      │  ❯ how does the grounding gate decide when to search?
│   3 ◈ Memory        │
│   4 ◷ Jobs          │  ◉ qwen3:8b · 4.2s · 312 tok
│   5 ◇ Skills        │  The gate reuses fresh knowledge when the best hit
│   6 ▣ Studio        │  scores ≥ 0.62 and every relevant entry is trusted.
│   7 ▥ Stats         │  Otherwise it fetches the web. [1][2]
│                     │
│ SYSTEM              │  evidence  [1] nodejs.org  [2] github.com
│ ctx ▰▰▰▱▱▱▱▱ 3.1k   │
│ mem 128 · kn 46     │
│ speed 42.0 tok/s    │
│                     │
│ ATTENTION           │
│ ! 2 drafts          │
│ all clear otherwise │
╰─────────────────────╯

╭──────────────────────────────────────────────────────────────────────────────╮
│ ❯ ask anything, or type / for commands                                       │
╰──────────────────────────────────────────────────────────────────────────────╯
 PgUp/PgDn scroll · g good · b bad · t tools · 1-9 source   composer · tab focus · ? help
```

| Key | Action |
| --- | --- |
| `tab` / `shift+tab` | Cycle focus: composer → view → sidebar |
| `^1` … `^7` | Jump to Chat, Sessions, Memory, Jobs, Skills, Studio, Stats |
| `^k` | Searchable command palette |
| `^r` | Searchable prompt history |
| `^g` / `?` | Keyboard help |
| `^t` | Theme picker (`arc`, `contrast`, `mono`) |
| `^n` | New session |
| `^l` | Clear the transcript without clearing the session |
| `esc` | Cancel a turn, close a panel, or return to the composer |
| `PgUp` / `PgDn`, `home` / `end` | Scroll the transcript |
| `g` / `b` | Rate the last answer |
| `1`–`9` | Inspect a citation |
| `t` | Toggle verbose tool output |

The seven views:

- **Chat** renders Markdown (headings, lists, tables, quotes, fenced code), streams answers, exposes citations, and keeps per-answer ratings inline.
- **Sessions** browses recent conversations, previews messages, resumes, renames, deletes, and exports to `workspace/exports/*.md`.
- **Memory** explores memories and knowledge, searches both, shows confidence/freshness, and forgets a memory.
- **Jobs** lists schedules, pauses or runs a job, inspects run history, and adds a job through a three-step wizard.
- **Skills** reviews pending and active skills and authored tools, with approve, reject, and enable/disable.
- **Studio** lists creator profiles, switches the active one, removes profiles, and launches the setup wizard.
- **Stats** shows feedback totals, a model leaderboard, memory distribution, live speed/context sparklines, and capacity notes.

The active theme is stored under `[ui].theme`; `/theme` opens a picker and `/compact` toggles the inline layout. Sidebar counts poll in the background, and any failed job, pending draft, or waiting approval is surfaced as attention.

While a turn is running, the footer shows the stage, elapsed time, and a cancel hint; the header keeps the reactor state, model, and context gauge visible. `esc` aborts the turn. Tool approvals show the reason, permissions, affected path/command/URL, and an edit preview — not raw JSON.

Rate a turn as soon as it finishes to teach openarc. Feedback is applied once per turn, adjusts how strongly the memories and sources behind that answer are recalled, and records which model produced a good answer. A `bad` rating drops the cited sources below the trust line, so the next relevant question re-verifies them on the web instead of repeating the same claim.

## Scheduled jobs and the daemon

Jobs are prompts on a standard five-field cron schedule — `minute hour day-of-month month day-of-week`, in local time. Lists, ranges, and steps work; Sunday is `0` or `7`; when both day fields are restricted they follow the usual cron OR rule. Each run gets a fresh session and shares global memory, so a morning brief can use what the agent learned yesterday.

```bash
openarc job add "Morning brief" --cron "0 9 * * 1-5" --prompt "Summarize the last 24 hours of AI news."
openarc jobs
openarc job run "Morning brief"     # run once, now
openarc job runs "Morning brief"    # recent output and sessions
openarc job off "Morning brief"
openarc job rm "Morning brief"
```

In the TUI:

```
/jobs
/job add Morning brief :: 0 9 * * 1-5 :: Summarize the last 24 hours of AI news.
/job on|off|rm|run|runs Morning brief
```

Start the scheduler:

```bash
openarc daemon                 # foreground; Ctrl+C stops it
openarc daemon --detach        # background
openarc daemon status
openarc daemon stop
```

The daemon claims a job by advancing `next_run_at` **before** execution, so a crash cannot hot-loop it. On restart a missed interval runs once, not once per missed minute, and runs left `running` by a killed daemon are marked failed. It writes a PID lock to `~/.openarc/openarc.pid` and logs to `~/.openarc/openarc.log`.

Unattended runs never approve dangerous tools: the daemon and `openarc job run` force deny-all, so shell and write calls are refused rather than waiting for an answer that will never come. Manual TUI runs follow the same rule and restore the interactive approval prompt afterward.

## Telegram

The Telegram interface uses Bot API **long polling**, so it needs no public URL, webhook, or open port. It answers direct messages only.

1. Create a bot with [@BotFather](https://t.me/BotFather) and copy the token.
2. Start in pairing mode:

   ```bash
   export OPENARC_TELEGRAM_TOKEN="123456:ABC..."
   openarc telegram
   ```

   The bot logs a pairing notice. Send it any DM and it replies with your numeric user ID.

3. Put that ID in the allowlist and restart:

   ```toml
   [telegram]
   token = "123456:ABC..."
   allowed_users = [123456789]   # numeric IDs are best; @usernames also work
   approval_timeout_seconds = 120
   ```

   Or keep it in the environment:

   ```bash
   export OPENARC_TELEGRAM_ALLOW="123456789,@raunak"
   openarc telegram
   ```

Only private chats from allowed users reach the agent. Numeric IDs never change; usernames can, so prefer IDs. Leave `allowed_users` empty to stay in pairing mode — the bot echoes IDs but will not run the agent for anyone.

Each chat gets its own session, persisted in SQLite, so a restart keeps the conversation. `/new` starts a fresh session without losing global memory.

```
/help              commands and usage
/new               start a fresh session
/status            model, context, and session
/stats             feedback, memory, and model scores
/memory            memory and knowledge counts
/sources           citations from the last answer
/context           last context budget
/good [note]       rate the last answer
/bad [note]        rate it as wrong
/model [name]      show or switch the model
/models            installed models
/profile           identity and persona
/jobs              scheduled jobs
/skills            approved and pending skills
/skill ...         approve|reject|on|off|rm <name>
/tools             approved and pending authored tools
/tool ...          approve|reject|on|off|rm <name>
/author            draft a skill or tool now
/whoami            chat, user, and session IDs
```

Dangerous tools become an inline-keyboard prompt: **Approve**, **Always allow**, or **Deny**. No answer within `approval_timeout_seconds` is a deny. "Always allow" is scoped to that chat and tool for the life of the bot process. Callbacks are checked against the originating chat, so one conversation cannot approve another's tool call.

Run `openarc telegram` and `openarc daemon` side by side if you want chat and scheduled jobs at the same time. They share the database; each process keeps its own approval policy. The bot process itself is deny-all after shutdown.

`OPENARC_TELEGRAM_API_BASE` points the client at a mock Bot API server for development; leave it unset in normal use.

## Configuration

Created on first run at `~/.openarc/config.toml`:

```toml
[agent]
# First-run seed. After that, edit live with /name, /callme, and /persona.
name = "Arc"
user_name = ""
persona = "a calm, precise local agent who prefers evidence over vibes."

[model]
# "ollama" (local, free), "openai" (any compatible API), or "anthropic".
provider = "ollama"
name = ""                 # empty = auto-pick for Ollama; required for cloud
base_url = ""             # empty = provider default (Ollama or cloud)
api_key = ""              # cloud only; prefer OPENARC_API_KEY
temperature = 0.4
context_window = 0        # 0 = RAM/KV sizing, or a 32k cloud cap
max_steps = 6
keep_alive = "5m"

[embed]
provider = "ollama"       # local embeddings stay free
enabled = true
model = ""                # empty = nomic-embed-text or text-embedding-3-small
base_url = ""
api_key = ""
dimensions = 0            # 0 = 768 for Ollama, 1536 for OpenAI

[grounding]
enabled = true
results = 5
max_pages = 2

[tools]
approval = "dangerous"    # "dangerous" | "all" | "none"
network = true
shell_timeout_ms = 30000

[authoring]
# Let the daemon draft skills or declarative tools while idle.
# Drafts land in skills/pending and tools/pending; they never activate alone.
enabled = false
idle_minutes = 30
interval_hours = 24
max_pending = 8

[telegram]
token = ""                # or OPENARC_TELEGRAM_TOKEN
allowed_users = []        # numeric IDs or @usernames; empty = pairing mode
approval_timeout_seconds = 120

[ui]
compact = false           # true = inline layout, no alternate screen
theme = "arc"             # "arc" | "contrast" | "mono"
```

Environment overrides:

| Variable | Purpose |
| --- | --- |
| `OPENARC_HOME` | Move the whole data directory (config, DB, workspace, traces) |
| `OPENARC_PROVIDER` | Override the provider (`ollama`, `openai`, `anthropic`) |
| `OPENARC_MODEL` | Override the model name |
| `OPENARC_BASE_URL` | Point at a different model endpoint |
| `OPENARC_API_KEY` | Cloud key; `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` also work |
| `OPENARC_EMBED_BASE_URL` | Optional embedding endpoint override |
| `OPENARC_EMBED_API_KEY` | Optional embedding key; falls back to the chat key |
| `OPENARC_TELEGRAM_TOKEN` | Telegram bot token from @BotFather |
| `OPENARC_TELEGRAM_ALLOW` | Comma-separated Telegram user IDs or @usernames |
| `OPENARC_AUTHORING=1` | Enable idle skill/tool drafting for the daemon |
| `OPENARC_AUTO_APPROVE=1` | Auto-approve tool calls in one-shot mode (use with care) |

Data lives in `~/.openarc/`:

```
openarc.db      sessions, channel sessions, memories, knowledge, turns, profile, personas, instructions, jobs, events
openarc.log     daemon and scheduler log
openarc.pid     daemon lock, present only while the daemon runs
workspace/      the only directory file tools can touch
traces/         JSONL event logs per session
skills/         approved skills (*.md) and drafts in skills/pending/
tools/          approved authored tools (*.json) and drafts in tools/pending/
authoring.json  timestamp of the last idle authoring pass
instructions/   reserved for instruction sets
```

## Cloud models (optional)

openarc uses Ollama by default and never contacts a paid API unless you explicitly change the provider. Cloud support is an adapter behind the same `ChatModel` port, so memory, tools, grounding, feedback, jobs, and Telegram keep working unchanged.

```toml
[model]
provider = "openai"                        # or "anthropic"
name = "gpt-4.1-mini"                      # required for cloud
base_url = "https://api.openai.com/v1"     # optional; provider default
api_key = ""                               # prefer the environment
```

```bash
export OPENARC_API_KEY="..."
openarc -m gpt-4.1-mini -p "hello"
```

- **`openai`** speaks `/v1/chat/completions` with streaming tool calls. It works with OpenAI and OpenAI-compatible gateways such as OpenRouter, Groq, Together, and local llama.cpp servers.
- **`anthropic`** speaks the native `/v1/messages` API, including `tool_use` / `tool_result` blocks.
- Defaults are `https://api.openai.com/v1` and `https://api.anthropic.com/v1`. Override `base_url` for a proxy or self-hosted endpoint.
- Keys are read from `OPENARC_API_KEY`, then `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`, then `[model].api_key`. They are never printed in errors or logs.
- `-m` and `/model` switch models **within** the configured provider. Changing providers is a config change, so a cloud model is never selected by accident.
- Cloud context is capped at 32k even when the model supports more. Set `context_window` to override the cap.
- Embeddings stay local and free by default, even with a cloud chat model. To use OpenAI embeddings, set `[embed].provider = "openai"`; it reuses `OPENAI_API_KEY` and defaults to `text-embedding-3-small`.

When a cloud provider is active, the assembled prompt — identity, retrieved memories, evidence, and tool results for that turn — is sent to that provider. Tools, storage, and embeddings remain local unless you change them. If that trade-off is not acceptable, stay on Ollama.

`openarc doctor` reports the active provider, whether a key is set, reachable models, and embedding status, so a missing key or model name fails before the first paid request.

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
| `skill_read` | read | auto (approved skills only) |
| `skill_propose`, `tool_propose` | — | auto (writes a pending draft only) |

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

## Identity, personas, and instructions

The agent's identity lives in SQLite and can be changed without editing files:

```
/name Nova                                  # what the agent calls itself
/callme Raunak                              # what it calls you
/persona add Brief :: answer in one sentence
/persona use Brief                          # switch personas
/persona edit Brief :: answer in at most two sentences
/persona rm Default
/profile                                    # current identity and persona
```

Personas are named prompts. Exactly one is active; it shapes the system prompt while `agent_name` and `user_name` stay independent.

Instruction sets are scoped and composable:

| Scope | Applies to | Add with |
| --- | --- | --- |
| `global` | every session | `/instruction add global Units :: Always use metric units.` |
| `agent` | this agent, every session | `/instruction add agent Style :: Prefer tables for comparisons.` |
| `session` | the current session only | `/instruction add session Task :: We are debugging SQLite.` |

`/instructions` lists them (`/instruction off <name>` pauses one, `/instruction rm <name>` deletes it). Enabled instructions from all three scopes are combined in priority order and trimmed to the system-prompt budget.

The `[agent]` block in `config.toml` is the **first-run seed**. After the database exists, use the commands above; changing the TOML later does not overwrite your live identity.

## Agent-authored skills and tools

The agent can extend itself by writing new capabilities, but it can never activate one on its own.

```bash
openarc author                         # ask the model for one draft now
openarc skills                         # active + pending skills
openarc skill approve deploy-checklist
openarc tools                          # active + pending authored tools
openarc tool approve release_notes
```

Drafts are ordinary files you can read before approving:

```
~/.openarc/skills/<name>.md            # Markdown with YAML-ish frontmatter
~/.openarc/skills/pending/<name>.md
~/.openarc/tools/<name>.json           # declarative spec
~/.openarc/tools/pending/<name>.json
```

- **Skills** are short procedures. Approved skills appear in a compact `<skills_index>` section of the system prompt; the model calls `skill_read` only when one is relevant. This keeps the prompt small instead of loading every procedure on every turn.
- **Authored tools** are declarative. A tool can make a public HTTPS `http_get`, read a relative file with `workspace_read`, or render a text `template`. There is no shell, no code generation, and no way to escape the workspace at execution time. Permissions are derived from the spec (`network`, `read`, or none).
- Built-in tool names are reserved and cannot be shadowed.
- `tool_propose` and `skill_propose` let the agent draft mid-conversation. `skill_read` only returns approved, enabled skills.
- **Idle authoring** is opt-in. With `[authoring].enabled = true`, the daemon waits for `idle_minutes` of scheduler quiet, then drafts at most one capability per `interval_hours`. It records the attempt before calling the model, so a broken model cannot create a retry loop. `max_pending` caps the review queue.
- Approval is always explicit, whether in the TUI, CLI, or Telegram. Rejecting deletes the draft; disabling keeps the file but removes it from the index or toolbox.
- Skills are re-read per turn, so a newly approved skill is visible immediately in every interface. Authored tools are registered in the process that approved them; other long-running processes (for example the daemon) pick up a new tool on their next start.

## Creator Studio

The Studio is a production copilot for short-form and long-form video. It does not post anywhere: there are no publishing APIs, no browser automation, and no auto-publishing. It drafts and exports, and you keep the final say.

Everything is driven by a **creator profile** in SQLite. Nothing about your niche, language, platforms, or visual style is hard-coded; the agent asks and stores your answers.

```bash
/studio setup                      # 12-step guided profile wizard
/studio list                       # the active profile first
/studio use Science shorts         # switch profiles
/studio set niche quantum physics  # edit one field on the active profile
/studio set platforms YouTube Shorts, Instagram Reels
/studio rm Science shorts
```

Defaults are only fallbacks and are shown before you accept them: YouTube Shorts + Instagram Reels + YouTube long-form, `shorts` and `long-form`, duration `varies by topic`, language `Hinglish`, script style `Roman Hinglish`, editor `Canva`. Change any of them in the wizard or with `/studio set`.

A concise summary of each profile is also stored as a `preference` memory, so the agent can use it in normal conversation without loading the whole record. The Studio is docs-first: when it needs to know how ElevenLabs, ChatGPT, Google Flow, Canva, CapCut, Premiere Pro, or DaVinci Resolve behaves, it is expected to read current official documentation and cite the version rather than rely on training knowledge.

Media work is local by design: `ffmpeg`/`ffprobe`, a local Whisper model, and a local vision model. ElevenLabs export of a formatted script, settings, and checklist is the default; API audio generation stays opt-in and cost-guarded.

## Architecture

Strict dependency direction: `domain ← application ← adapters ← composition`. The domain has no imports from Node, React, or SQLite.

```
src/
  domain/          entities, events, errors, ports, services, value objects
  application/     config, agent loop, toolbox
  adapters/        ollama, openai, anthropic, sqlite, search, reader, tools,
                   execution, toml, telegram
  composition/     container.ts — the only place everything is wired
  interface/cli/   Ink TUI, one-shot mode, doctor, args
  interface/telegram/  long-polling bot, commands, inline approvals
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the turn sequence, port contracts, and extension points.

## Development

```bash
pnpm typecheck     # tsc --noEmit
pnpm test          # vitest, 246 tests
pnpm test:watch
pnpm doctor
```

The test suite covers freshness/TTL logic, the grounding gate, feedback policy, profile/persona and instruction management, creator-profile setup and activation, cron parsing and scheduling, job execution and daemon recovery, Telegram Bot API mapping and bot routing, approval timeouts, OpenAI/Anthropic streaming and tool-call assembly, cloud configuration, CLI parsing, the shared TUI command registry, session listing/rename/export, terminal width and Markdown helpers, workspace router state, context budgeting, capability file storage and approval, authored-tool execution and validation, idle authoring gates, the full agent loop (with fake models and tools), tool policy, and the SQLite repositories.

## Status and roadmap

Working today:

- Local chat with streaming, tool calls, and step limits
- 24-hour grounding policy with citations and staleness labels
- Feedback-driven learning: good/bad ratings adjust recall, dispute sources, and rank models
- Editable identity, named personas, and scoped instruction sets
- SQLite memory + knowledge ledger + traces
- Web search and page reading with fallbacks
- File, shell, memory, and time tools with an approval policy
- Ink TUI and one-shot CLI
- Full-screen workspace with seven views, a focus system, Markdown transcript, session browser, memory explorer, jobs and capability dashboards, Studio profiles, and live stats
- Always-on daemon with cron jobs, safe unattended approvals, and run history
- Telegram DMs with per-chat sessions, inline approvals, and the same memory and feedback loop
- Optional cloud models: OpenAI-compatible APIs and native Anthropic, defaulting back to Ollama
- Agent-authored skills and declarative tools: drafted during idle time, reviewed as files, only active after explicit approval
- Creator Studio profiles: a guided setup wizard, multiple profiles, a clear active profile, and a summary kept in memory

Possible next steps:

- Hardware-aware model fit planning and routing for 8 GB machines
- A coding mode with explicitly registered project roots
- Studio research, performance analysis, retention scripts, media timing, and edit-guidance pipelines
- A richer search provider behind the same `SearchProvider` port
- `sqlite-vec` for larger memory stores
- More declarative authored-tool kinds, still without generated-code execution

## License

MIT.
