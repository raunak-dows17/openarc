# Benchmarks

Everything claimed in the root README comes from here, and every number is reproducible.

## Run

```bash
ollama serve                      # in another terminal
pnpm openarc bench --model qwen3:8b --write
```

`openarc bench` starts its own gateway on a random port, then runs the workload three ways:

| Phase | What it measures |
| --- | --- |
| `direct` | Straight to the model server. The baseline. |
| `cold` | Through the gateway with `x-openarc-no-cache: 1`. Proxy, redaction, and ledger overhead with no cache benefit. |
| `warm` | Through the gateway normally. Cache hits. |

Use `--file benchmarks/workload.json` for a custom workload, `--limit n` for a quicker run, `--max-tokens n` to cap generation length (default 256), and `--json` for machine-readable output. `--write` saves a timestamped JSON result into `benchmarks/results/`.

**Run it alone.** A local model competes with everything else on your machine. During development, a concurrent test run turned 13 s responses into 276 s ones and made the comparison meaningless. Close other work first, and re-run if the numbers look implausible.

## Workload design

`workload.json` is the default workload. Each question appears twice — once as asked, once reworded — because that is what people actually do. Two prompts carry PII so the redaction path is measured too.

No prompt contains a volatile cue (`latest`, `now`, `today`, a year, a price). Those are deliberately never cached, so including them would measure nothing.

## Reading the results

- `p50` / `p95` are wall-clock per request, including the client round trip.
- `tokens` counts tokens actually spent. A cache hit spends zero, even though the replayed response still carries the original usage field for client compatibility.
- `tokens avoided` is `cold - warm`: the work the cache saved.
- `placeholder leaks` counts responses where a redaction placeholder reached the client. It must be `0`.

## Recording a result honestly

Results are only meaningful with their context. When you commit a result, note the machine, the model, and the date — an 8 GB laptop and a 64 GB workstation are different claims. Local inference costs no money, so `estimatedCostUsd` is a real zero and `unpriced` counts are expected for local models.
