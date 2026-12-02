#!/usr/bin/env bash
set -euo pipefail
set +x
umask 077

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
SESSION_FILE="$ROOT_DIR/.self/session.json"
EXPORT_LOG="$ROOT_DIR/.self/export.log"

cd "$ROOT_DIR"
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--import=$ROOT_DIR/apps/desk/src/load-root-env.mjs"
mkdir -p "$ROOT_DIR/.self"
chmod 700 "$ROOT_DIR/.self"

if [[ "${1:-}" == "--complete" ]]; then
  if [[ ! -f "$SESSION_FILE" ]]; then
    printf 'No registration session found at .self/session.json\n' >&2
    exit 1
  fi

  corepack pnpm exec self-agent register wait \
    --session "$SESSION_FILE" \
    --timeout-seconds 1800

  if corepack pnpm exec self-agent register export \
    --session "$SESSION_FILE" \
    --unsafe \
    --print-private-key 2>"$EXPORT_LOG" |
    node --input-type=commonjs -e '
const fs = require("node:fs");
const envPath = process.argv[1];
let exportedKey = "";

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  exportedKey += chunk;
});
process.stdin.on("end", () => {
  const [keyLine, ...metadataLines] = exportedKey.trimEnd().split(/\r?\n/);
  let metadata;
  try {
    metadata = JSON.parse(metadataLines.join("\n"));
  } catch {
    console.error("Export command returned unexpected output; .env was not changed.");
    process.exitCode = 1;
    return;
  }
  exportedKey = keyLine;
  if (!/^(?:0x)?[0-9a-f]{64}$/i.test(exportedKey)) {
    console.error("Exported key has an unexpected format; .env was not changed.");
    process.exitCode = 1;
    return;
  }
  if (metadata.ok !== true || metadata.printed !== true || metadata.registered !== true) {
    console.error("Export command did not confirm a registered agent; .env was not changed.");
    process.exitCode = 1;
    return;
  }

  const key = exportedKey.startsWith("0x") ? exportedKey : `0x${exportedKey}`;
  const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
  const lines = existing
    .split(/\r?\n/)
    .filter((line) => !line.startsWith("HUNTER_AGENT_PRIVATE_KEY="));
  lines.push(`HUNTER_AGENT_PRIVATE_KEY=${key}`);
  fs.writeFileSync(envPath, `${lines.filter(Boolean).join("\n")}\n`, { mode: 0o600 });
  fs.chmodSync(envPath, 0o600);
});
' "$ROOT_DIR/.env"; then
    rm -f -- "$EXPORT_LOG"
    printf 'HUNTER_AGENT_PRIVATE_KEY saved in .env (value redacted).\n'
  else
    status=$?
    chmod 600 "$EXPORT_LOG"
    printf 'Key export failed (exit %s); private diagnostic log retained at .self/export.log\n' "$status" >&2
    exit "$status"
  fi

  exit 0
fi

if [[ $# -ne 0 ]]; then
  printf 'Usage: %s [--complete]\n' "$0" >&2
  exit 2
fi

corepack pnpm exec self-agent register init \
  --mode wallet-free \
  --network mainnet \
  --out "$SESSION_FILE"
chmod 600 "$SESSION_FILE"
corepack pnpm exec self-agent register open --session "$SESSION_FILE"
printf '\nScan the QR code with the Self app. After scanning, tell the operator "scanned".\n'
