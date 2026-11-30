#!/usr/bin/env bash
# Local development helper: bundled MinIO in docker + typst/tinymist from .tools/ + `bun run dev`.
#
#   scripts/dev.sh up      start MinIO (+ create bucket) with the S3 API on localhost:9000, fetch tools
#   scripts/dev.sh env     print `export ...` lines:   eval "$(scripts/dev.sh env)"
#   scripts/dev.sh run     up + run `bun run dev` (server + web) with that environment
#   scripts/dev.sh down    stop MinIO (data kept); `down -v` also deletes the DEV MinIO volume (typst-collab-dev_minio-data)
#
# Credentials/ports come from ./.env (same variables as docker compose), with the same defaults.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export TOOLS_DIR="${TOOLS_DIR:-$ROOT/.tools}"
# Dedicated compose project (containers, network, volumes `typst-collab-dev_*`): never shares state with the production
# stack (`typst-collab`), so `docker compose down -v` there cannot wipe dev data and vice versa.
DEV_PROJECT="typst-collab-dev"
COMPOSE=(docker compose -p "$DEV_PROJECT" -f docker-compose.yml -f docker-compose.dev.yml)

# read a variable from .env (not sourced) with a default
envval() { local v; v="$(grep -E "^$1=" .env 2>/dev/null | tail -1 | cut -d= -f2- || true)"; echo "${v:-$2}"; }

env_lines() {
  local user pass bucket port region
  user="$(envval MINIO_ROOT_USER typstcollab)"
  pass="$(envval MINIO_ROOT_PASSWORD change-me-minio-secret)"
  bucket="$(envval S3_BUCKET typst-collab)"
  region="$(envval S3_REGION us-east-1)"
  port="$(envval MINIO_API_PORT 9000)"
  cat <<ENV
export PATH="$TOOLS_DIR:\$PATH"
export PORT=3000
export DATA_DIR="$ROOT/data"
export PUBLIC_URL="\${PUBLIC_URL:-http://localhost:5173}"  # the SPA is served by Vite in dev (it proxies /api, /ws, /mcp to :3000): share and invite links must point there
# local development defaults to the open server (no sign-in): AUTH_MODE=accounts scripts/dev.sh run  (or export it) to work on the
# login / sharing / admin screens (first start: admin/admin, then choose a new password)
export AUTH_MODE="\${AUTH_MODE:-none}"
export S3_ENDPOINT="http://localhost:$port"
export S3_REGION="$region"
export S3_BUCKET="$bucket"
export S3_ACCESS_KEY_ID="$user"
export S3_SECRET_ACCESS_KEY="$pass"
export S3_FORCE_PATH_STYLE=true
export TYPST_BIN="$TOOLS_DIR/typst"
export TINYMIST_BIN="$TOOLS_DIR/tinymist"
ENV
  [ -d "$TOOLS_DIR/fonts" ] && echo "export FONT_DIR=\"$TOOLS_DIR/fonts\""
  return 0
}

up() {
  "$ROOT/scripts/fetch-tools.sh"
  # font pack (docker build of the fonts stage; skipped with SKIP_FONTS=1)
  [ "${SKIP_FONTS:-0}" = 1 ] || "$ROOT/scripts/fetch-fonts.sh"
  "${COMPOSE[@]}" up -d minio minio-init
  # wait for the one-shot bucket creation
  for _ in $(seq 1 60); do
    st="$("${COMPOSE[@]}" ps -a --format '{{.State}} {{.ExitCode}}' minio-init 2>/dev/null | head -1 || true)"
    case "$st" in "exited 0") break ;; "exited "*) echo "minio-init failed" >&2; "${COMPOSE[@]}" logs minio-init >&2; exit 1 ;; esac
    sleep 1
  done
  echo
  echo "MinIO S3 API: http://localhost:$(envval MINIO_API_PORT 9000)   console: http://localhost:$(envval MINIO_CONSOLE_PORT 9001)"
  echo "Now run the app with this environment:"
  echo "  eval \"\$(scripts/dev.sh env)\" && bun install && bun run dev"
  echo "(or simply: scripts/dev.sh run)"
}

case "${1:-}" in
  up) up ;;
  env) env_lines ;;
  run) up >&2; eval "$(env_lines)"; mkdir -p "$DATA_DIR"; exec bun run dev ;;
  down) shift; "${COMPOSE[@]}" down "$@" ;;
  *) sed -n '2,10p' "$0"; exit 1 ;;
esac
