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
EXPORT_OUTPUT=""
EXPORT_DIAGNOSTIC=""
ENV_FILE="$ROOT_DIR/.env"
trap 'rm -f -- "${EXPORT_OUTPUT:-}" "${EXPORT_DIAGNOSTIC:-}"' EXIT

self_agent() {
  npx --yes --package=@selfxyz/agent-sdk@0.3.1 self-agent "$@"
}

if (( COMPLETE )); then
  node "$ROOT_DIR/scripts/register-hunter-helper.mjs" check \
    "$ENV_FILE" "$TARGET_VARIABLE" "$CONFIRM"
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

  SESSION_STAGE="$(node "$ROOT_DIR/scripts/register-hunter-helper.mjs" stage "$SESSION_FILE")"
  if [[ "$SESSION_STAGE" != "onchain_verified" ]]; then
    self_agent register wait \
      --session "$SESSION_FILE" \
      --timeout-seconds 1800
  else
    printf 'Slot %s is already onchain_verified; skipping registration wait and exporting its key.\n' "$SLOT"
  fi

  EXPORT_OUTPUT="$(mktemp "$ROOT_DIR/.self/export-slot${SLOT}.XXXXXX")"
  EXPORT_DIAGNOSTIC="$(mktemp "$ROOT_DIR/.self/export-diagnostic-slot${SLOT}.XXXXXX")"
  chmod 600 "$EXPORT_OUTPUT"
  chmod 600 "$EXPORT_DIAGNOSTIC"
  if self_agent register export \
    --session "$SESSION_FILE" \
    --unsafe \
    --print-private-key >"$EXPORT_OUTPUT" 2>"$EXPORT_DIAGNOSTIC"; then
    node "$ROOT_DIR/scripts/register-hunter-helper.mjs" redact "$EXPORT_DIAGNOSTIC"
    mv -- "$EXPORT_DIAGNOSTIC" "$EXPORT_LOG"
    EXPORT_DIAGNOSTIC=""
    if node "$ROOT_DIR/scripts/register-hunter-helper.mjs" save \
      "$ENV_FILE" "$TARGET_VARIABLE" "$CONFIRM" "$EXPORT_OUTPUT" "$EXPORT_LOG"; then
      rm -f -- "$EXPORT_OUTPUT" "$EXPORT_LOG"
      printf '%s saved in .env (value redacted).\n' "$TARGET_VARIABLE"
      exit 0
    else
      status=$?
    fi
  else
    status=$?
  fi

  if [[ -n "$EXPORT_DIAGNOSTIC" ]]; then
    node "$ROOT_DIR/scripts/register-hunter-helper.mjs" redact "$EXPORT_DIAGNOSTIC"
    mv -- "$EXPORT_DIAGNOSTIC" "$EXPORT_LOG"
    EXPORT_DIAGNOSTIC=""
  fi
  rm -f -- "$EXPORT_OUTPUT"
  EXPORT_OUTPUT=""
  if (( status != 0 )); then
    chmod 600 "$EXPORT_LOG"
    printf 'Key export failed (exit %s); private diagnostic log retained at .self/export-slot%s.log\n' "$status" "$SLOT" >&2
    exit "$status"
  fi

  printf 'Key export failed; .env was not changed. See sanitized diagnostic log at .self/export-slot%s.log\n' "$SLOT" >&2
  exit 1
fi

self_agent register init \
  --mode wallet-free \
  --network mainnet \
  --out "$SESSION_FILE"
chmod 600 "$SESSION_FILE"
self_agent register open --session "$SESSION_FILE"
printf '\nScan the QR code with the Self app. After scanning, tell the operator "scanned".\n'
