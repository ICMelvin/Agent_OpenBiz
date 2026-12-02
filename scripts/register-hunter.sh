#!/usr/bin/env bash
set -euo pipefail
set +x
umask 077

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
SLOT=""
COMPLETE=0
CONFIRM=0

usage() {
  printf 'Usage: %s --slot 1|2 [--complete] [--confirm]\n' "$0" >&2
}

while (($#)); do
  case "$1" in
    --slot)
      if [[ $# -lt 2 || -n "$SLOT" ]]; then
        usage
        exit 2
      fi
      SLOT="$2"
      shift 2
      ;;
    --complete)
      COMPLETE=1
      shift
      ;;
    --confirm)
      CONFIRM=1
      shift
      ;;
    *)
      usage
      exit 2
      ;;
  esac
done

if [[ "$SLOT" != "1" && "$SLOT" != "2" ]] || (( CONFIRM && ! COMPLETE )); then
  usage
  exit 2
fi

case "$SLOT" in
  1) TARGET_VARIABLE="HUNTER_AGENT_PRIVATE_KEY" ;;
  2) TARGET_VARIABLE="HUNTER_AGENT_2_PRIVATE_KEY" ;;
esac

SESSION_FILE="$ROOT_DIR/.self/session-slot${SLOT}.json"
EXPORT_LOG="$ROOT_DIR/.self/export-slot${SLOT}.log"
ENV_FILE="$ROOT_DIR/.env"

self_agent() {
  npx --yes --package=@selfxyz/agent-sdk@0.3.1 self-agent "$@"
}

if (( COMPLETE )); then
  node - "$ENV_FILE" "$TARGET_VARIABLE" "$CONFIRM" <<'NODE'
const fs = require("node:fs");
const [envPath, variableName, confirmOverwrite] = process.argv.slice(2);
const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
const hasExistingValue = existing.split(/\r?\n/).some((line) => {
  const prefix = `${variableName}=`;
  if (!line.startsWith(prefix)) return false;
  let value = line.slice(prefix.length).trim();
  if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) {
    value = value.slice(1, -1).trim();
  }
  return value.length > 0;
});
if (hasExistingValue && confirmOverwrite !== "1") {
  console.error(`${variableName} already has a value; use --confirm to overwrite it. .env was not changed.`);
  process.exitCode = 1;
}
NODE
fi

cd "$ROOT_DIR"
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--import=$ROOT_DIR/apps/desk/src/load-root-env.mjs"
mkdir -p "$ROOT_DIR/.self"
chmod 700 "$ROOT_DIR/.self"

if (( COMPLETE )); then
  if [[ ! -f "$SESSION_FILE" ]]; then
    printf 'No registration session found for slot %s\n' "$SLOT" >&2
    exit 1
  fi

  self_agent register wait \
    --session "$SESSION_FILE" \
    --timeout-seconds 1800

  if self_agent register export \
    --session "$SESSION_FILE" \
    --unsafe \
    --print-private-key 2>"$EXPORT_LOG" |
    node --input-type=commonjs -e '
const fs = require("node:fs");
let exportedKey = "";

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  exportedKey += chunk;
});
process.stdin.on("end", () => {
  const [envPath, variableName, confirmOverwrite] = process.argv.slice(1);
  if (!/^HUNTER_AGENT(?:_2)?_PRIVATE_KEY$/.test(variableName)) {
    console.error("Invalid hunter key slot; .env was not changed.");
    process.exitCode = 1;
    return;
  }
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
    .filter((line) => !line.startsWith(`${variableName}=`));
  const hasExistingValue = existing.split(/\r?\n/).some((line) => {
    const prefix = `${variableName}=`;
    if (!line.startsWith(prefix)) return false;
    let value = line.slice(prefix.length).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) {
      value = value.slice(1, -1).trim();
    }
    return value.length > 0;
  });
  if (hasExistingValue && confirmOverwrite !== "1") {
    console.error(`${variableName} already has a value; rerun with --confirm. .env was not changed.`);
    process.exitCode = 1;
    return;
  }
  lines.push(`${variableName}=${key}`);
  fs.writeFileSync(envPath, `${lines.filter(Boolean).join("\n")}\n`, { mode: 0o600 });
  fs.chmodSync(envPath, 0o600);
});
' "$ENV_FILE" "$TARGET_VARIABLE" "$CONFIRM"; then
    rm -f -- "$EXPORT_LOG"
    printf '%s saved in .env (value redacted).\n' "$TARGET_VARIABLE"
  else
    status=$?
    chmod 600 "$EXPORT_LOG"
    printf 'Key export failed (exit %s); private diagnostic log retained at .self/export-slot%s.log\n' "$status" "$SLOT" >&2
    exit "$status"
  fi

  exit 0
fi

self_agent register init \
  --mode wallet-free \
  --network mainnet \
  --out "$SESSION_FILE"
chmod 600 "$SESSION_FILE"
self_agent register open --session "$SESSION_FILE"
printf '\nScan the QR code with the Self app. After scanning, tell the operator "scanned".\n'
