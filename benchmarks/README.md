# Benchmarks

Everything claimed in the root README comes from here, and every number is reproducible.

## Run

```bash
ollama serve                      # in another terminal
pnpm openarc bench --model qwen3:8b --reasoning-effort none --write
```

`openarc bench` starts its own gateway on a random port, then runs the workload three ways:

| Phase | What it measures |
| --- | --- |
| `direct` | Straight to the model server. The baseline. |
| `cold` | Through the gateway with `x-openarc-no-cache: 1`. Proxy, redaction, and ledger overhead with no cache benefit. |
| `warm` | Through the gateway normally, asking the same questions again. Exact hits. |
| `semantic` | Questions the cache has never seen, reworded from a prompt stored above. Only the similarity search can answer these. |

Use `--file benchmarks/workload.json` for a custom workload, `--limit n` for a quicker run, `--max-tokens n` to cap generation length (default 256), and `--json` for machine-readable output. `--write` saves a timestamped JSON result into `benchmarks/results/`.

**Turn thinking off for the run.** `--reasoning-effort none` is passed through to the model server. Without it a reasoning model such as `qwen3:8b` can spend the entire `max_tokens` budget on its chain of thought and return `content: ""`. openarc will not cache an empty answer — replaying one would be worse than a miss — so every phase shows zero hits and the benchmark measures nothing. The bench counts empty answers and prints a warning if they appear.

**Run it alone.** A local model competes with everything else on your machine. During development, a concurrent test run turned 13 s responses into 276 s ones and made the comparison meaningless. Close other work first, and re-run if the numbers look implausible.

**A failed request does not discard the run.** A prompt that never answers is recorded as a failure, the run continues, and the summary reports `errors` plus the reason. The percentiles only cover prompts that produced an answer.

## Workload design

`workload.json` is the default workload. Each question appears twice — once as asked, once reworded — because that is what people actually do. Two prompts carry PII so the redaction path is measured too.

Four entries are marked `"probe": true`. They are never sent in the direct, cold, or warm phases; they run only in the semantic phase, against a cache that has never seen that exact text. A hit there can only come from the embedding search. If one misses, it is reported as a miss — the threshold is deliberately conservative.

No prompt contains a volatile cue (`latest`, `now`, `today`, a year, a price). Those are deliberately never cached, so including them would measure nothing.

## Reading the results

- `p50` / `p95` are wall-clock per request, including the client round trip.
- `tokens` counts tokens actually spent. A cache hit spends zero, even though the replayed response still carries the original usage field for client compatibility.
- `tokens avoided` is `cold - warm`: the work the cache saved.
- `placeholder leaks` counts responses where a redaction placeholder reached the client. It must be `0`.
- `empty answers` counts responses with no content. Above zero, the hit rate is not a cache problem — see the thinking note above.
- `semantic hit rate` is how many never-before-seen rewordings the cache matched. `mean similarity` is the average cosine of those matches; the threshold is 0.93, so 0.93–0.96 is a real match but not a comfortable one.

## Recording a result honestly

Results are only meaningful with their context. When you commit a result, note the machine, the model, and the date — an 8 GB laptop and a 64 GB workstation are different claims. Local inference costs no money, so `estimatedCostUsd` is a real zero and `unpriced` counts are expected for local models.
