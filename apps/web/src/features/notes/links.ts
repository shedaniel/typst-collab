import { tryNormalizePath } from "@typst-collab/shared";

/** What a link or an image source in a note points at. `null` means: not allowed, render it inert. */
export type LinkTarget =
  | { type: "external"; href: string }
  | { type: "anchor"; id: string }
  | { type: "file"; path: string; fragment: string };

/** The only schemes a note may link to. Everything else (`javascript:`, `data:`, `vbscript:`, `file:`, `blob:`, …) is refused. */
const EXTERNAL = new Set(["http:", "https:", "mailto:"]);

/**
 * The one URL policy for Markdown. Browsers drop tabs, newlines and other control characters from a URL and ignore spaces
 * around it, so `java\tscript:` is `javascript:`: the scheme is read from a copy with all of those removed.
 * A reference without a scheme is a project path, resolved against the folder of `fromPath` (a leading `/` means the project
 * root). It must stay inside the project: `../../x` out of the root, backslashes, a `//host` network-path reference and
 * escapes that decode to any of those are refused.
 */
export function resolveTarget(raw: string, fromPath: string): LinkTarget | null {
  if (typeof raw !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const squashed = raw.replace(/[\p{Cc}\p{Cf}\p{Z}\s]/gu, "");
  if (!squashed) return null;
  if (squashed.length > 4096) return null;
  const scheme = /^([a-z][a-z0-9+.-]*:)/i.exec(squashed)?.[1]?.toLowerCase();
  if (scheme) {
    if (!EXTERNAL.has(scheme)) return null;
    try {
      const url = new URL(squashed);
      return EXTERNAL.has(url.protocol) ? { type: "external", href: url.href } : null;
    } catch { return null; }
  }
  if (squashed.startsWith("#")) {
    const id = safeDecode(squashed.slice(1));
    return id === null ? null : { type: "anchor", id };
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith("//") || trimmed.startsWith("\\") || trimmed.includes("\\")) return null;
  let rest = trimmed;
  let fragment = "";
  const hash = rest.indexOf("#");
  if (hash >= 0) { fragment = safeDecode(rest.slice(hash + 1)) ?? ""; rest = rest.slice(0, hash); }
  const q = rest.indexOf("?");
  if (q >= 0) rest = rest.slice(0, q);
  const decoded = safeDecode(rest);
  // eslint-disable-next-line no-control-regex
  if (decoded === null || !decoded || decoded.includes("\\") || /[\u0000-\u001f\u007f]/.test(decoded) || decoded.startsWith("//")) return null;
  const out: string[] = decoded.startsWith("/") ? [] : fromPath.split("/").slice(0, -1);
  for (const seg of decoded.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") { if (!out.length) return null; out.pop(); continue; }
    out.push(seg);
  }
  if (!out.length) return null;
  const path = tryNormalizePath(out.join("/"));
  return path ? { type: "file", path, fragment } : null;
}

function safeDecode(s: string): string | null {
  try { return decodeURIComponent(s); } catch { return null; }
}

/** `to` as a path relative to the folder of `from` (both project paths): the form a note's links and images use. */
export function relativePath(from: string, to: string): string {
  const base = from.split("/").slice(0, -1);
  const target = to.split("/");
  let i = 0;
  while (i < base.length && i < target.length - 1 && base[i] === target[i]) i++;
  return [...base.slice(i).map(() => ".."), ...target.slice(i)].join("/");
}

/** Markdown link destinations may not hold spaces or parentheses unescaped; angle brackets are the portable way. */
export function markdownDestination(path: string): string {
  return /[\s()<>]/.test(path) ? `<${path.replace(/[<>]/g, encodeURIComponent)}>` : path;
}

/** GitHub-style heading slug (`## Hello, World!` → `hello-world`), unique within a document through `seen`. */
export function slugOf(text: string, seen: Map<string, number>): string {
  const base = text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-") || "section";
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  return n === 0 ? base : `${base}-${n}`;
}
