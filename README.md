# openarc

**A local AI gateway.** One OpenAI-compatible endpoint in front of your models that answers repeat questions from a semantic cache, keeps PII out of prompts, enforces token budgets, and records every request.

```
your client ──► openarc ──► Ollama / OpenAI / any OpenAI-compatible server
                  │
                  ├─ semantic cache     repeat questions in milliseconds
                  ├─ PII redaction      emails, cards, IPs, keys never leave
                  ├─ token budgets      per-project daily ceiling, hard stop
                  └─ request ledger     tokens, latency, cache hits, cost
```

Point any OpenAI-compatible client at `http://127.0.0.1:8787/v1`. Nothing else changes.

## Why

Three things are true for almost everyone using AI models:

1. **You ask the same thing twice.** Slightly reworded, but the same. Every repeat pays full latency and full compute.
2. **You paste real data into prompts.** Emails, phone numbers, card numbers, internal IPs, API keys.
3. **You cannot see what you spent.** Tokens, latency, which project used what.

openarc sits in the middle and fixes all three without changing how you work.

## Measured

Apple M4 (16 GB), macOS, Node 26.5.0, Ollama 0.21.2, `qwen3:8b` with `reasoning_effort: none`, 6 Dec 2026. Ten prompts, plus four reworded questions the cache had never seen.

| Phase | Requests | p50 | p95 | Tokens spent | Cache |
| --- | --- | --- | --- | --- | --- |
| direct to Ollama | 10 | 2,582 ms | 14,581 ms | 1,041 | — |
| through the gateway, cold | 10 | 2,237 ms | 13,951 ms | 976 | 0 hits |
| through the gateway, repeated | 10 | **2 ms** | 3 ms | 0 | 10/10 exact |
| through the gateway, reworded | 4 | **17 ms** | 21 ms | 0 | 4/4 semantic |

- **A repeat is ~1,100× faster at p50** (2,237 ms → 2 ms) and spends no tokens.
- **A reworded question is ~130× faster** (2,237 ms → 17 ms), matched at a mean cosine similarity of **0.954**.
- **976 tokens avoided** across the repeated phase, with **4 redactions and 0 placeholder leaks**.
- **The proxy is not the bottleneck.** Cold p50 lands 13% *below* direct, which is an ordering artifact: the cold phase runs after direct, so Ollama's prompt cache is already warm. Either way the gap is small next to a two-second generation.

The numbers are from `benchmarks/results/bench-1796534308127.json`. Token counts differ slightly between phases because generation length is not deterministic. Local inference costs no money, so "tokens avoided" measures compute and latency, not dollars.

Semantic matching is deliberately conservative: "Compare TCP and UDP in two sentences" scores **0.922** against the stored prompt and does **not** hit, because the threshold is 0.93. A miss costs one model call; a wrong hit costs correctness.

Reproduce it yourself: `openarc bench --model qwen3:8b --reasoning-effort none` (needs `ollama serve` running).

## 60-second demo

```bash
# terminal 1 — start the gateway
openarc serve

# terminal 2 — ask something with PII in it
curl -s localhost:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -H 'x-openarc-project: demo' \
  -d '{"model":"qwen3:8b","max_tokens":256,"reasoning_effort":"none",
       "messages":[{"role":"user",
       "content":"Draft a note to raunak@example.com about the 192.168.1.42 server."}]}' \
  | jq -r '.choices[0].message.content'

# the model saw [[EMAIL_1]] and [[IP_1]] — you see the real values back
openarc redact "email raunak@example.com about 192.168.1.42"

# ask again: milliseconds, no model call
curl -s -D- -o/dev/null localhost:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -H 'x-openarc-project: demo' \
  -d '{"model":"qwen3:8b","max_tokens":256,"reasoning_effort":"none",
       "messages":[{"role":"user",
       "content":"Draft a note to raunak@example.com about the 192.168.1.42 server."}]}' \
  | grep -i x-openarc

openarc status
```

`reasoning_effort: "none"` is there because qwen3 is a thinking model: without it, a small `max_tokens` is spent on the chain of thought and the answer comes back empty. Drop it for models that do not reason, or raise `max_tokens` if you want the thinking.

A recorded run is in [`demo.cast`](demo.cast) — 8 seconds, no edits. Re-record it with `asciinema rec --command "bash scripts/demo.sh" demo.cast`.

Every response carries `x-openarc-cache`, `x-openarc-cache-kind`, `x-openarc-redacted`, and `x-openarc-latency-ms`, so the effect is visible without reading logs.

## Install

```bash
pnpm install
pnpm start            # serves on http://127.0.0.1:8787
```

Requirements: Node >= 22.13, pnpm, and a model server. Default upstream is Ollama (`ollama serve`). No build step — it runs through `tsx`.

## Commands

| Command | What it does |
| --- | --- |
| `openarc serve` | Start the gateway (`--port`, `--host`, `--upstream`) |
| `openarc status` | Ledger summary: requests, hit rate, latency percentiles, tokens, cost (`--since 24h`, `--project`, `--json`) |
| `openarc bench` | Run the workload three ways and print the comparison (`--model`, `--file`, `--limit`, `--write`) |
| `openarc cache` | `stats`, `clear`, or `prune` the cache |
| `openarc redact "<text>"` | Show exactly what the model would receive |

## Configuration

Environment-first, so it runs with no config file.

| Variable | Default | Meaning |
| --- | --- | --- |
| `OPENARC_UPSTREAM_URL` | `http://127.0.0.1:11434/v1` | Model server base URL |
| `OPENARC_UPSTREAM_KEY` | — | Bearer token for a paid upstream |
| `OPENARC_GATEWAY_PORT` / `_HOST` | `8787` / `127.0.0.1` | Where to listen |
| `OPENARC_CACHE` | `on` | Master switch for the cache |
| `OPENARC_CACHE_TTL_SECONDS` | `3600` | How long an answer stays valid |
| `OPENARC_CACHE_THRESHOLD` | `0.93` | Cosine similarity needed for a semantic hit |
| `OPENARC_EMBED_MODEL` | `nomic-embed-text` | Embedding model for similarity |
| `OPENARC_REDACT` | `on` | PII redaction |
| `OPENARC_BUDGET_DAILY_TOKENS` | `0` | Daily cap per project; `0` is unlimited |
| `OPENARC_BUDGET_PROJECT_CAPS` | — | `"docs=200000,code=500000"` |
| `OPENARC_GATEWAY_DB` | `~/.openarc/gateway.db` | Ledger and cache location |

Request headers:

| Header | Effect |
| --- | --- |
| `x-openarc-project` | Tags the request for budgets and reporting |
| `x-openarc-no-cache` | Skips the cache for this request (the answer is still stored) |

## How it works

```
budget ──► cache lookup ──► redact ──► upstream ──► restore ──► ledger + cache write
```

- **Cache lookup runs before redaction**, so a hit costs no redaction work and never touches the network.
- **Two lookup paths.** An exact SHA-256 of the normalised conversation (always available), then an embedding similarity search that catches reworded questions. Without an embedding model it degrades to exact matching instead of failing.
- **Volatile prompts are never cached.** "latest", "today", "now", prices, weather, scores, and years bypass the cache entirely. Being wrong is worse than being slow.
- **Redaction is reversible.** Sensitive spans become stable placeholders (`[[EMAIL_1]]`), so the model can still reason about "the email". Original values are restored in the answer and in reasoning traces, including when a placeholder is split across streaming chunks.
- **Budgets fail closed.** Over the cap returns HTTP 429 with an OpenAI-shaped error. Failed requests do not consume budget.
- **Pricing is honest.** Local inference is a real zero. A model with no published price is reported as *unpriced* rather than as a free request. Cost figures come from a versioned price table and are labelled estimates.

## Limits

Stated plainly, because a tool that hides its edges is hard to trust:

- **Redaction is pattern-based.** Emails, phone numbers, payment cards (Luhn-checked), IPs, IBANs, Indian PAN and 12-digit national IDs, and known API-key formats are detected. **Names and street addresses are not** — that needs a model, and a wrong guess corrupts your prompt.
- **The cache is per model and per conversation shape.** A system prompt change is a different key.
- **Reasoning traces are not cached**, only the answer. A cached reply has no reasoning field.
- **An empty answer is never cached.** A reasoning model can spend its whole token budget thinking and return no `content`; replaying that would be worse than a miss. openarc warns on stderr instead of silently filling nothing — raise `max_tokens` or send `reasoning_effort: "none"`.
- **There is no authentication.** Bind to `127.0.0.1` (the default) or put it behind something that authenticates.
- **Only OpenAI-shaped upstreams.** Ollama, OpenAI, OpenRouter, vLLM, and llama.cpp's server all work. Anthropic's native API does not — reach it through an OpenAI-compatible route if you need it.
- **Semantic hits can be wrong.** The threshold is tunable; `x-openarc-no-cache` is the escape hatch.
- **The ledger and cache are local SQLite files, in plaintext.** Redaction protects the prompt on its way to the model, not the copy stored in `~/.openarc/gateway.db`. Treat that file like any other database.

## Repository layout

```
packages/gateway   the v2 gateway (this README)
packages/agent     the v1 agent: local-first chat, memory, tools, TUI, daemon
benchmarks/        workloads and recorded results
```

`packages/agent` is the earlier project, kept because it works and because the gateway borrows ideas from it (freshness policy, SQLite vector storage, clean architecture). Its own README is in that directory. The two packages share no code; a boundary test enforces it.

## Development

```bash
pnpm typecheck      # tsc --noEmit across both packages
pnpm test           # vitest: gateway + agent
pnpm test:gateway   # gateway only
pnpm agent          # run the v1 agent
```

The gateway follows `domain ← application ← adapters ← composition`. The domain has no Node imports, the application layer has no storage or HTTP imports, and tests enforce both. Storage, upstream calls, and the HTTP surface are injected, so the whole pipeline is tested without a network.

## License

MIT.
