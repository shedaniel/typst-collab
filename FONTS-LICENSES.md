# Font pack: licences

typst-collab ships a preloaded font pack so that documents using common families (for example
`#set text(font: "New Computer Modern Sans")`) compile without "unknown font family" warnings, both on the server
(PDF export, MCP, language server) and in the browser preview.

The fonts are **not stored in this git repository**: they are downloaded and checksum-verified while the Docker
image is built (`scripts/font-pack.sh`, checksums in `scripts/fonts.sha256`), or by `scripts/fetch-fonts.sh` for
local development. The licence texts of every family are installed next to the fonts, in `licenses/<family>/`
(inside the image: `/usr/share/fonts/typst-collab/licenses/`), together with this file.

All fonts are free to use, embed and redistribute. Summary:

| Family | Licence |
|---|---|
| New Computer Modern (Roman, Book, Sans, Mono, Math, Sans Math) | GUST Font License (GFL; LPPL-style, free) |
| Latin Modern (+ Latin Modern Math) | GUST Font License (GFL) |
| TeX Gyre (Adventor, Bonum, Chorus, Cursor, Heros, Pagella, Schola, Termes; + Math) | GUST Font License (GFL) |
| Libertinus (Serif, Sans, Mono, Math) | SIL Open Font License 1.1 |
| STIX Two (Text, Math) | SIL Open Font License 1.1 |
| Inter | SIL Open Font License 1.1 |
| Noto Sans, Noto Serif, Noto Sans Mono, Noto Sans Math, Noto Sans Symbols, Noto Color Emoji | SIL Open Font License 1.1 |
| Noto Sans CJK SC (basic pack); Noto Sans / Serif CJK SC, TC, JP, KR, HK and all Noto scripts (full pack) | SIL Open Font License 1.1 |
| Source Serif 4, Source Sans 3, Source Code Pro | SIL Open Font License 1.1 |
| JetBrains Mono, Fira Code, Fira Sans | SIL Open Font License 1.1 |
| IBM Plex Sans, Serif, Mono | SIL Open Font License 1.1 |
| EB Garamond, Cormorant Garamond, Lora, Merriweather, Lato | SIL Open Font License 1.1 |
| Roboto | Apache License 2.0 |

Notes:

- Reserved Font Names of some OFL fonts forbid shipping *modified* fonts under the same name. The files in this
  pack are unmodified upstream releases (or unmodified Debian packages).
- The authoritative texts are the `licenses/` files shipped with the fonts, taken from the upstream releases or from
  the Debian package `copyright` files (`licenses/debian-<package>/copyright`).
- Typst itself additionally embeds Libertinus Serif, New Computer Modern, New Computer Modern Math and DejaVu Sans Mono.
