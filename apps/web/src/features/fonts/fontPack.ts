import { DEFAULT_FONT_FILES } from "./bundledFonts";

/** One file of the server-side default font pack (GET /api/fonts/default). */
export interface PackFont { family: string; style?: string; weight?: number; file: string; size: number; cjk?: boolean; url: string }

/** Typst's own defaults: always loaded. Everything else in a large pack loads when the document names the family. */
const ALWAYS = new Set(["new computer modern", "new computer modern math", "libertinus serif", "libertinus math", "dejavu sans mono"]);
const EAGER_MAX_BYTES = 750_000;

const BUNDLED_FAMILY: [RegExp, string][] = [
  [/^DejaVuSansMono/, "DejaVu Sans Mono"], [/^LibertinusSerif/, "Libertinus Serif"],
  [/^NewCMMath/, "New Computer Modern Math"], [/^NewCM10/, "New Computer Modern"],
];

const bundled = (): PackFont[] =>
  DEFAULT_FONT_FILES.map((file) => ({
    family: BUNDLED_FAMILY.find(([re]) => re.test(file))?.[1] ?? file,
    style: /Bold/.test(file) ? "Bold" : /Italic|Oblique/.test(file) ? "Italic" : "Regular",
    file, size: 0, url: `/typst-fonts/${file}`,
  }));

let pack: Promise<{ fonts: PackFont[]; source: "server" | "bundled" }> | null = null;

/**
 * The default font pack: the server's (shared with PDF export and tinymist) when it exists, otherwise the small set
 * bundled with the app. Fetched once per page load.
 */
export function getFontPack() {
  pack ??= (async () => {
    try {
      const res = await fetch("/api/fonts/default");
      if (res.ok) {
        const list = (await res.json()) as Omit<PackFont, "url">[];
        if (Array.isArray(list) && list.length) {
          return { source: "server" as const, fonts: list.map((f) => ({ ...f, url: `${location.origin}/api/fonts/files/${encodeURIComponent(f.file)}` })) };
        }
      }
    } catch { /* offline or old server: use the bundled set */ }
    return { source: "bundled" as const, fonts: bundled().map((f) => ({ ...f, url: new URL(f.url, location.origin).href })) };
  })();
  return pack;
}

const CJK = /[⺀-鿿가-힯豈-﫿＀-￯]/;
const EMOJI = /\p{Extended_Pictographic}/u;
const isEmojiFamily = (f: PackFont) => /emoji/i.test(f.family);

/** Fonts the preview should load for these sources: small ones always; big ones (CJK, emoji, large families) on demand. */
export function neededPackFonts(all: PackFont[], sources: string[]): PackFont[] {
  const joined = sources.join("\n");
  const lower = joined.toLowerCase();
  const wantsCjk = CJK.test(joined);
  const wantsEmoji = EMOJI.test(joined);
  return all.filter((f) => {
    if (f.cjk) return wantsCjk || lower.includes(f.family.toLowerCase());
    if (isEmojiFamily(f)) return wantsEmoji || lower.includes(f.family.toLowerCase());
    const fam = f.family.toLowerCase();
    if (f.size === 0 || ALWAYS.has(fam)) return f.size <= EAGER_MAX_BYTES || lower.includes(fam) || f.size === 0;
    return lower.includes(fam);
  });
}

export const packKey = (f: PackFont) => `pack:${f.file}:${f.size}`;

export interface FamilyGroup { family: string; styles: string[]; source: "pack" | "project" }

export function groupFamilies(fonts: { family: string; style?: string }[], source: "pack" | "project"): FamilyGroup[] {
  const map = new Map<string, Set<string>>();
  for (const f of fonts) map.set(f.family, (map.get(f.family) ?? new Set()).add(f.style ?? "Regular"));
  return [...map.entries()].map(([family, styles]) => ({ family, styles: [...styles], source })).sort((a, b) => a.family.localeCompare(b.family));
}
