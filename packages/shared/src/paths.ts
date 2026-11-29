/** Path + file-kind helpers shared by server and web. Paths are POSIX, project-relative, no leading slash. */

export class InvalidPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidPathError";
  }
}

export const MAX_PATH_LENGTH = 512;
export const MAX_SEGMENT_LENGTH = 255;
/** Text files larger than this are rejected (use an asset instead). */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;
/** Per-asset upload cap (bytes). */
export const MAX_ASSET_BYTES = 100 * 1024 * 1024;

/** Validate + normalize a project-relative path. Throws InvalidPathError. */
export function normalizePath(input: string): string {
  if (typeof input !== "string") throw new InvalidPathError("Path must be a string");
  let p = input.trim().normalize("NFC");
  if (p.includes("\\")) throw new InvalidPathError("Backslashes are not allowed in paths");
  p = p.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!p) throw new InvalidPathError("Path is empty");
  if (p.length > MAX_PATH_LENGTH) throw new InvalidPathError("Path too long");
  const segs = p.split("/");
  for (const s of segs) {
    if (!s || s === "." || s === "..") throw new InvalidPathError(`Invalid path segment "${s}"`);
    if (s.length > MAX_SEGMENT_LENGTH) throw new InvalidPathError("Path segment too long");
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f<>:"|?*]/.test(s)) throw new InvalidPathError(`Illegal character in "${s}"`);
  }
  return segs.join("/");
}

export function tryNormalizePath(input: string): string | null {
  try {
    return normalizePath(input);
  } catch {
    return null;
  }
}

export const dirname = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
export const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);
export const extname = (p: string) => {
  const b = basename(p);
  const i = b.lastIndexOf(".");
  return i <= 0 ? "" : b.slice(i + 1).toLowerCase();
};

/** Extensions stored as collaborative text (Yjs). Everything else is a binary asset in S3. */
export const TEXT_EXTENSIONS = new Set([
  "typ", "typc", "bib", "yml", "yaml", "json", "jsonc", "csv", "tsv", "toml", "txt", "md", "xml", "html", "css", "tex", "csl", "ini", "cfg", "log",
]);
export const FONT_EXTENSIONS = new Set(["ttf", "otf", "ttc"]);
export const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"]);

export const isTextPath = (p: string) => TEXT_EXTENSIONS.has(extname(p));
export const isTypstPath = (p: string) => extname(p) === "typ";
/** Custom fonts are assets located under `fonts/` with a font extension. */
export const isFontPath = (p: string) => p.startsWith("fonts/") && FONT_EXTENSIONS.has(extname(p));

const MIME: Record<string, string> = {
  typ: "text/plain", bib: "text/plain", json: "application/json", csv: "text/csv", yaml: "text/yaml", yml: "text/yaml",
  toml: "text/plain", md: "text/markdown", txt: "text/plain", xml: "application/xml", html: "text/html", css: "text/css",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon", pdf: "application/pdf",
  ttf: "font/ttf", otf: "font/otf", ttc: "font/collection", woff: "font/woff", woff2: "font/woff2",
  mp4: "video/mp4", mp3: "audio/mpeg", wav: "audio/wav", zip: "application/zip",
};
export const guessMime = (p: string) => MIME[extname(p)] ?? "application/octet-stream";
