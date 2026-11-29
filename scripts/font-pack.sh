#!/usr/bin/env bash
# Assemble the typst-collab font pack into a flat directory.
#
#   scripts/font-pack.sh <out-dir> [basic|full]
#
# Runs inside the Dockerfile `fonts` stage (Debian trixie, root). Do not run it on your workstation; use
# `scripts/fetch-fonts.sh` which drives the same stage through `docker build`.
#
# Sources:
#   * Debian packages (signed by the distro) for Latin Modern, TeX Gyre, Noto, Inter, Lato, Fira Code, JetBrains Mono,
#     Source Sans 3, Roboto.
#   * Pinned upstream downloads (GitHub release assets / commit-pinned raw files / CTAN), every one verified against
#     scripts/fonts.sha256. When an upstream file changes (CTAN is a rolling archive) the build stops with a checksum
#     error; re-run with FONTS_UPDATE_SUMS=1 to regenerate the checksum file after reviewing the change.
# Only .ttf/.otf/.ttc end up in <out-dir> (Typst cannot read woff/woff2); licence texts go to <out-dir>/licenses/.
set -euo pipefail

OUT="${1:?usage: font-pack.sh <out-dir> [basic|full]}"
PACK="${2:-${FONT_PACK:-basic}}"
case "$PACK" in basic|full) ;; *) echo "FONT_PACK must be basic or full (got '$PACK')" >&2; exit 1 ;; esac

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SUMS="$HERE/fonts.sha256"
DL="${FONT_DL_DIR:-/tmp/font-dl}"
mkdir -p "$OUT/licenses" "$DL"
touch "$SUMS"

# ---------------------------------------------------------------------------------------------------- helpers
fetch() { # <url> -> prints local path
  local url="$1" file expected actual
  file="$DL/$(printf '%s' "$url" | sha256sum | cut -c1-12)/$(basename "${url%%\?*}")"   # keeps the original file name
  mkdir -p "$(dirname "$file")"
  if [ ! -s "$file" ]; then
    curl -fsSL --retry 5 --retry-delay 2 -o "$file.part" "$url" || { echo "download failed: $url" >&2; exit 1; }
    mv "$file.part" "$file"
  fi
  actual="$(sha256sum "$file" | cut -d' ' -f1)"
  expected="$(awk -v u="$url" '$2==u{print $1}' "$SUMS" | head -1)"
  if [ "${FONTS_UPDATE_SUMS:-0}" = 1 ]; then
    if [ "$expected" != "$actual" ]; then
      grep -vF "  $url" "$SUMS" > "$SUMS.new" || true; echo "$actual  $url" >> "$SUMS.new"; mv "$SUMS.new" "$SUMS"
    fi
  elif [ -z "$expected" ]; then
    echo "no checksum for $url (sha256 $actual); run with FONTS_UPDATE_SUMS=1 to record it" >&2; exit 1
  elif [ "$expected" != "$actual" ]; then
    echo "CHECKSUM MISMATCH for $url" >&2; echo "  expected $expected" >&2; echo "  actual   $actual" >&2; exit 1
  fi
  echo "$file"
}

put() { # copy font files flat into $OUT, refuse silent overwrites with different content
  local f base
  for f in "$@"; do
    [ -f "$f" ] || { echo "missing font file: $f" >&2; exit 1; }
    base="$(basename "$f")"
    case "$base" in *\[*|*Variable*|*-VF.*) continue ;; esac   # variable fonts: not reliably supported by Typst
    if [ -e "$OUT/$base" ] && ! cmp -s "$f" "$OUT/$base"; then echo "file name collision: $base" >&2; exit 1; fi
    install -m 0644 "$f" "$OUT/$base"
  done
}

lic() { # <name> <file>...  -> licenses/<name>/
  local name="$1"; shift
  mkdir -p "$OUT/licenses/$name"
  for f in "$@"; do [ -f "$f" ] && install -m 0644 "$f" "$OUT/licenses/$name/$(basename "$f")"; done
  return 0
}

unz() { # <zip> <name> -> extracted dir
  local d="$DL/x-$2"; rm -rf "$d"; mkdir -p "$d"; unzip -q -o "$1" -d "$d"; rm -rf "$d/__MACOSX"; echo "$d"
}

# ---------------------------------------------------------------------------------------------------- Debian packages
APT="fonts-lmodern fonts-texgyre fonts-texgyre-math fonts-noto-core fonts-noto-mono fonts-noto-color-emoji
     fonts-inter fonts-lato fonts-firacode fonts-jetbrains-mono fonts-adobe-sourcesans3 fonts-roboto-unhinted"
[ "$PACK" = full ] && APT="$APT fonts-noto-cjk"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
# shellcheck disable=SC2086
apt-get install -y -qq --no-install-recommends ca-certificates curl unzip $APT >/dev/null

for p in $APT; do lic "debian-$p" "/usr/share/doc/$p/copyright"; done

# Latin Modern (+ Math), TeX Gyre (+ Math)
put /usr/share/texmf/fonts/opentype/public/lm/*.otf /usr/share/texmf/fonts/opentype/public/lm-math/*.otf
put /usr/share/texmf/fonts/opentype/public/tex-gyre/*.otf
put /usr/share/texmf/fonts/opentype/public/tex-gyre-math/*.otf
N=/usr/share/fonts/truetype/noto
# Noto Sans / Serif / Sans Mono (+ Math, Symbols, Display), Noto Color Emoji (CBDT bitmaps; Typst renders those)
put "$N"/NotoSans-*.ttf "$N"/NotoSansDisplay-*.ttf "$N"/NotoSerif-*.ttf "$N"/NotoSerifDisplay-*.ttf \
    "$N"/NotoSansMono-*.ttf "$N"/NotoSansMath-Regular.ttf "$N"/NotoSansSymbols-*.ttf "$N"/NotoColorEmoji.ttf
if [ "$PACK" = full ]; then
  put "$N"/*.ttf                                    # every script in noto-core
  put /usr/share/fonts/opentype/noto/*.ttc          # Noto Sans/Serif CJK (SC, TC, JP, KR, HK), Regular + Bold
fi
put /usr/share/fonts/opentype/inter/Inter-*.otf
[ "$PACK" = full ] && put /usr/share/fonts/opentype/inter/InterDisplay-*.otf
put /usr/share/fonts/truetype/lato/*.ttf
put /usr/share/fonts/truetype/firacode/*.ttf
put /usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-*.ttf
put /usr/share/fonts/opentype/sourcesans3/*.otf
put $(find /usr/share/fonts/truetype/roboto -name "*.ttf" | sort)

# ---------------------------------------------------------------------------------------------------- upstream downloads
GH=https://github.com

# New Computer Modern: Roman (10pt + 08pt "Book"), Sans, Mono, Math, Sans Math (Typst embeds only Roman, Mono and Math)
z="$(unz "$(fetch https://mirrors.ctan.org/fonts/newcomputermodern.zip)" ncm)"
put "$z"/newcomputermodern/otf/NewCM10-*.otf "$z"/newcomputermodern/otf/NewCM08-*.otf \
    "$z"/newcomputermodern/otf/NewCMSans10-*.otf "$z"/newcomputermodern/otf/NewCMSans08-*.otf \
    "$z"/newcomputermodern/otf/NewCMMono10-*.otf "$z"/newcomputermodern/otf/NewCMMath-*.otf \
    "$z"/newcomputermodern/otf/NewCMSansMath-*.otf
lic new-computer-modern "$z"/newcomputermodern/License.txt "$z"/newcomputermodern/README

# Libertinus (Serif, Sans, Mono, Math)
z="$(unz "$(fetch $GH/alerque/libertinus/releases/download/v7.051/Libertinus-7.051.zip)" libertinus)"
for f in "$z"/Libertinus-7.051/static/OTF/*.otf; do
  case "$f" in *Keyboard*|*Initials*) ;; *) put "$f" ;; esac
done
lic libertinus "$z"/Libertinus-7.051/OFL.txt

# Source Serif 4 (text optical size), Source Code Pro
z="$(unz "$(fetch $GH/adobe-fonts/source-serif/releases/download/4.005R/source-serif-4.005_Desktop.zip)" source-serif)"
put "$z"/source-serif-4.005_Desktop/TTF/SourceSerif4-*.ttf
lic source-serif-4 "$z"/source-serif-4.005_Desktop/LICENSE.md
z="$(unz "$(fetch "$GH/adobe-fonts/source-code-pro/releases/download/2.042R-u/1.062R-i/1.026R-vf/OTF-source-code-pro-2.042R-u_1.062R-i.zip")" source-code-pro)"
put "$z"/OTF/SourceCodePro-*.otf
lic source-code-pro "$(fetch https://raw.githubusercontent.com/adobe-fonts/source-code-pro/2.042R-u/1.062R-i/1.026R-vf/LICENSE.md)"

# Cormorant Garamond
z="$(unz "$(fetch $GH/CatharsisFonts/Cormorant/releases/download/v4.002/Cormorant_Install_v4.002.zip)" cormorant)"
put "$z"/Cormorant_Install_v4.002/CormorantGaramond-*.otf
lic cormorant "$z"/Cormorant_Install_v4.002/OFL.txt

# Lora (static TTF), Merriweather (static TTF), EB Garamond (static OTF)
z="$(unz "$(fetch $GH/cyrealtype/Lora-Cyrillic/releases/download/v3.021/Lora.zip)" lora)"
put "$z"/ttf/Lora-*.ttf
lic lora "$(fetch $GH/cyrealtype/Lora-Cyrillic/releases/download/v3.021/OFL.txt)"
R=https://raw.githubusercontent.com
M=$R/SorkinType/Merriweather/4481226b336843648b5b2ee64f75737f262ded15
for s in Black BlackItalic Bold BoldItalic Italic Light LightItalic Regular; do put "$(fetch $M/fonts/ttf/Merriweather-$s.ttf)"; done
lic merriweather "$(fetch $M/OFL.txt)"
E=$R/octaviopardo/EBGaramond12/106a4a6d377987459ae5e68673a4570f13b957fb
for s in Regular Italic Medium MediumItalic SemiBold SemiBoldItalic Bold BoldItalic ExtraBold ExtraBoldItalic; do put "$(fetch $E/fonts/otf/EBGaramond-$s.otf)"; done
lic eb-garamond "$(fetch $E/OFL.txt)"

# STIX Two (Text, Math)
S=$R/stipub/stixfonts/v2.13b171
for s in Text-Regular Text-Italic Text-Medium Text-MediumItalic Text-SemiBold Text-SemiBoldItalic Text-Bold Text-BoldItalic Math-Regular; do
  put "$(fetch $S/fonts/static_otf/STIXTwo$s.otf)"
done
lic stix-two "$(fetch $S/OFL.txt)"

# Fira Sans
F=$R/google/fonts/5026800714d07231937d92eb4cceabf06e05d74e/ofl/firasans
for w in Thin ExtraLight Light Regular Medium SemiBold Bold ExtraBold Black; do
  put "$(fetch $F/FiraSans-$w.ttf)"
  case $w in Regular) put "$(fetch $F/FiraSans-Italic.ttf)" ;; *) put "$(fetch $F/FiraSans-${w}Italic.ttf)" ;; esac
done
lic fira-sans "$(fetch $F/OFL.txt)"

# IBM Plex Sans / Serif / Mono (OTF)
for fam in sans serif mono; do
  z="$(unz "$(fetch "$GH/IBM/plex/releases/download/%40ibm%2Fplex-$fam%401.1.0/ibm-plex-$fam.zip")" "plex-$fam")"
  put "$z"/ibm-plex-$fam/fonts/complete/otf/*.otf
  lic "ibm-plex-$fam" "$z"/ibm-plex-$fam/LICENSE.txt
done

# Noto Sans CJK SC, Regular + Bold (full pack ships the complete CJK collections instead)
if [ "$PACK" = basic ]; then
  C=$R/notofonts/noto-cjk/Sans2.004
  put "$(fetch $C/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf)" "$(fetch $C/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Bold.otf)"
  lic noto-cjk "$(fetch $C/LICENSE)"
else
  lic noto-cjk "$(fetch $R/notofonts/noto-cjk/Sans2.004/LICENSE)"
fi

# ---------------------------------------------------------------------------------------------------- finish
[ -f "$HERE/../FONTS-LICENSES.md" ] && install -m 0644 "$HERE/../FONTS-LICENSES.md" "$OUT/FONTS-LICENSES.md"
find "$OUT" -type f \( -iname '*.woff' -o -iname '*.woff2' \) -delete
n="$(find "$OUT" -maxdepth 1 -type f \( -iname '*.ttf' -o -iname '*.otf' -o -iname '*.ttc' \) | wc -l)"
echo "font pack '$PACK': $n font files, $(du -sh "$OUT" | cut -f1)"
