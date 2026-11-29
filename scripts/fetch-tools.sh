#!/usr/bin/env bash
# Download the pinned `typst` CLI and `tinymist` for this machine into <repo>/.tools/.
#
#   scripts/fetch-tools.sh            # install/upgrade only what is missing or has the wrong version
#   scripts/fetch-tools.sh --force    # re-download even if the version matches
#
# Versions: TYPST_VERSION / TINYMIST_VERSION from the environment, else from ./.env,
# else from scripts/versions.env (single source of truth, also used by the Dockerfile).
# Override the install dir with TOOLS_DIR=/some/dir. A binary with a different version is replaced,
# but the old one is kept next to it as <name>.prev.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS_DIR="${TOOLS_DIR:-$ROOT/.tools}"
FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

# .env overrides (only for variables not already set in the environment); parsed, not sourced.
if [ -f "$ROOT/.env" ]; then
  for v in TYPST_VERSION TINYMIST_VERSION; do
    if [ -z "${!v:-}" ]; then
      val="$(grep -E "^${v}=" "$ROOT/.env" | tail -1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//' || true)"
      [ -n "$val" ] && export "$v=$val"
    fi
  done
fi
# shellcheck source=versions.env
. "$ROOT/scripts/versions.env"

case "$(uname -s)" in
  Darwin) os=apple-darwin ;;
  Linux)  os=unknown-linux-musl ;;   # static builds: work on glibc and musl distros
  *) echo "unsupported OS: $(uname -s)" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64|aarch64) arch=aarch64 ;;
  x86_64|amd64)  arch=x86_64 ;;
  *) echo "unsupported CPU: $(uname -m)" >&2; exit 1 ;;
esac
triple="$arch-$os"

sha256_check() { # <expected-hex> <file>
  if command -v sha256sum >/dev/null; then echo "$1  $2" | sha256sum -c - >/dev/null
  else echo "$1  $2" | shasum -a 256 -c - >/dev/null; fi
}

installed_typst()    { "$TOOLS_DIR/typst" --version 2>/dev/null | awk 'NR==1{print $2}' || true; }
installed_tinymist() { "$TOOLS_DIR/tinymist" --version 2>/dev/null | awk '/Build Git Describe:/{sub(/^v/,"",$4); print $4}' || true; }

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TOOLS_DIR"

install_bin() { # <name> <extracted-file>
  local name="$1" src="$2"
  if [ -e "$TOOLS_DIR/$name" ]; then mv -f "$TOOLS_DIR/$name" "$TOOLS_DIR/$name.prev"; fi
  install -m 0755 "$src" "$TOOLS_DIR/$name.new" && mv -f "$TOOLS_DIR/$name.new" "$TOOLS_DIR/$name"
}

# ---- typst
have="$(installed_typst)"
if [ "$FORCE" = 0 ] && [ "$have" = "$TYPST_VERSION" ]; then
  echo "typst $TYPST_VERSION already installed ($TOOLS_DIR/typst)"
else
  [ -n "$have" ] && echo "typst: replacing $have with $TYPST_VERSION (old binary kept as typst.prev)"
  echo "downloading typst $TYPST_VERSION ($triple)..."
  curl -fsSL --retry 3 -o "$TMP/typst.tar.xz" \
    "https://github.com/typst/typst/releases/download/v$TYPST_VERSION/typst-$triple.tar.xz"
  tar -xJf "$TMP/typst.tar.xz" -C "$TMP" "typst-$triple/typst"
  install_bin typst "$TMP/typst-$triple/typst"
fi

# ---- tinymist
have="$(installed_tinymist)"
if [ "$FORCE" = 0 ] && [ "$have" = "$TINYMIST_VERSION" ]; then
  echo "tinymist $TINYMIST_VERSION already installed ($TOOLS_DIR/tinymist)"
else
  [ -n "$have" ] && echo "tinymist: replacing $have with $TINYMIST_VERSION (old binary kept as tinymist.prev)"
  echo "downloading tinymist $TINYMIST_VERSION ($triple)..."
  base="https://github.com/Myriad-Dreamin/tinymist/releases/download/v$TINYMIST_VERSION/tinymist-$triple.tar.gz"
  curl -fsSL --retry 3 -o "$TMP/tinymist.tar.gz" "$base"
  sum="$(curl -fsSL --retry 3 "$base.sha256" | cut -d' ' -f1)"
  sha256_check "$sum" "$TMP/tinymist.tar.gz"
  tar -xzf "$TMP/tinymist.tar.gz" -C "$TMP" "tinymist-$triple/tinymist"
  install_bin tinymist "$TMP/tinymist-$triple/tinymist"
fi

echo
echo "Tools in $TOOLS_DIR:"
echo "  typst    $(installed_typst)"
echo "  tinymist $(installed_tinymist)"
echo "Use them with:  export PATH=\"$TOOLS_DIR:\$PATH\"   (scripts/dev.sh does this for you)"
