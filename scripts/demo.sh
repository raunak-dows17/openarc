#!/usr/bin/env bash
# A 60-second, deterministic tour of the gateway. Safe to record:
#
#   asciinema rec --command "bash scripts/demo.sh" demo.cast
#
# It uses a throwaway OPENARC_HOME, so your real ledger is untouched.
set -euo pipefail

PORT="${PORT:-8788}"
MODEL="${MODEL:-qwen3:8b}"
BASE="http://127.0.0.1:${PORT}"
HOME_DIR="$(mktemp -d -t openarc-demo-XXXXXX)"
GATEWAY_PID=""

cleanup() {
  if [[ -n "${GATEWAY_PID}" ]] && kill -0 "${GATEWAY_PID}" 2>/dev/null; then
    kill "${GATEWAY_PID}" 2>/dev/null || true
    wait "${GATEWAY_PID}" 2>/dev/null || true
  fi
  rm -rf "${HOME_DIR}"
}
trap cleanup EXIT

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
note() { printf '\033[2m%s\033[0m\n' "$*"; }
content() { python3 -c 'import json,sys; print(json.load(sys.stdin)["choices"][0]["message"]["content"])'; }
header() { grep -i "^x-openarc-\(cache\|redacted\|latency\)" || true; }

ask() {
  # reasoning_effort "none" keeps a thinking model from spending the whole
  # budget on chain of thought and answering with empty content.
  curl -sS --max-time 300 -D /tmp/openarc-demo-headers.txt \
    -X POST "${BASE}/v1/chat/completions" \
    -H 'content-type: application/json' \
    -H 'x-openarc-project: demo' \
    -d "{\"model\":\"${MODEL}\",\"messages\":[{\"role\":\"user\",\"content\":\"$1\"}],\"max_tokens\":256,\"reasoning_effort\":\"none\"}"
}

say "1. start the gateway"
OPENARC_HOME="${HOME_DIR}" OPENARC_GATEWAY_PORT="${PORT}" \
  pnpm --silent tsx packages/gateway/src/index.ts serve >/tmp/openarc-demo-serve.log 2>&1 &
GATEWAY_PID=$!
for _ in $(seq 1 40); do
  curl -sf "${BASE}/healthz" >/dev/null 2>&1 && break
  sleep 0.25
done
curl -sS "${BASE}/healthz"; echo

say "2. ask once, with PII in the prompt"
note "one model call — the cost we are about to avoid"
ask "Draft a one-line note to raunak@example.com about the 192.168.1.42 server." | content
header < /tmp/openarc-demo-headers.txt

say "3. what the model actually received"
OPENARC_HOME="${HOME_DIR}" pnpm --silent tsx packages/gateway/src/index.ts redact \
  "Draft a one-line note to raunak@example.com about the 192.168.1.42 server."

say "4. ask the same thing again"
ask "Draft a one-line note to raunak@example.com about the 192.168.1.42 server." | content
header < /tmp/openarc-demo-headers.txt

say "5. ask it a slightly different way"
ask "Write a short note for raunak@example.com saying the 192.168.1.42 server is done." | content
header < /tmp/openarc-demo-headers.txt

say "6. what the gateway recorded"
OPENARC_HOME="${HOME_DIR}" pnpm --silent tsx packages/gateway/src/index.ts status --since all
