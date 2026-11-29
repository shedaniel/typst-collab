#!/usr/bin/env bash
# Build the typst-collab font pack for local development into <repo>/.tools/fonts.
#
#   scripts/fetch-fonts.sh            # FONT_PACK from the environment / .env, default "basic"
#   scripts/fetch-fonts.sh full       # also all Noto scripts and the full CJK collections (much bigger)
#   scripts/fetch-fonts.sh --force    # rebuild even if the same pack is already installed
#
# This runs the Dockerfile `fonts` stage (the exact same recipe as the image: scripts/font-pack.sh) and exports its
# result, so it needs Docker. The server picks <repo>/.tools/fonts up automatically (or set FONT_DIR).
# Override the target with TOOLS_DIR=/some/dir (fonts go to $TOOLS_DIR/fonts).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS_DIR="${TOOLS_DIR:-$ROOT/.tools}"
DEST="$TOOLS_DIR/fonts"

PACK="${FONT_PACK:-}"
if [ -z "$PACK" ] && [ -f "$ROOT/.env" ]; then
  PACK="$(grep -E '^FONT_PACK=' "$ROOT/.env" | tail -1 | cut -d= -f2- | tr -d "\"' " || true)"
fi
FORCE=0
for a in "$@"; do
  case "$a" in
    --force) FORCE=1 ;;
    basic|full) PACK="$a" ;;
    *) sed -n '2,10p' "$0"; exit 1 ;;
  esac
done
PACK="${PACK:-basic}"

command -v docker >/dev/null || { echo "docker is required to build the font pack (it runs the Dockerfile 'fonts' stage)" >&2; exit 1; }

# Stamp = pack + the recipe's checksums/script, so changing the recipe triggers a rebuild.
STAMP="$PACK $(cat "$ROOT/scripts/font-pack.sh" "$ROOT/scripts/fonts.sha256" | shasum -a 256 | cut -d' ' -f1)"
if [ "$FORCE" = 0 ] && [ -f "$DEST/.font-pack" ] && [ "$(cat "$DEST/.font-pack")" = "$STAMP" ]; then
  echo "font pack '$PACK' already installed in $DEST ($(find "$DEST" -maxdepth 1 -type f \( -name '*.ttf' -o -name '*.otf' -o -name '*.ttc' \) | wc -l | tr -d ' ') files)"
  exit 0
fi

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
echo "building font pack '$PACK' (downloads a few hundred MB on the first run)..."
docker build --target fonts-export --build-arg "FONT_PACK=$PACK" --output "type=local,dest=$TMP/out" -f "$ROOT/Dockerfile" "$ROOT"

mkdir -p "$TOOLS_DIR"
rm -rf "$DEST.new"; mv "$TMP/out" "$DEST.new"
echo "$STAMP" > "$DEST.new/.font-pack"
rm -rf "$DEST"; mv "$DEST.new" "$DEST"
echo
echo "font pack '$PACK' installed in $DEST: $(find "$DEST" -maxdepth 1 -type f \( -name '*.ttf' -o -name '*.otf' -o -name '*.ttc' \) | wc -l | tr -d ' ') files, $(du -sh "$DEST" | cut -f1)"
echo "The server uses it automatically (FONT_DIR=$DEST)."
