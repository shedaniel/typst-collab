import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Hono } from "hono";
import type { AppConfig } from "../context";
import { NotFoundError } from "./errors";
import { FONT_EXCEPTIONS } from "./font-exceptions";
import { log } from "./log";
import { parseRange } from "./rest";

/** One font face of the server-side font pack (a .ttc file yields one entry per face). */
export interface DefaultFont {
  family: string;
  style: "normal" | "italic" | "oblique";
  weight: number;
  /** File name inside FONT_DIR, servable at /api/fonts/files/<file>. */
  file: string;
  /** Size in bytes of `file` (shared by all faces of a .ttc). */
  size: number;
  /** Covers Chinese / Japanese / Korean (OS/2 code page bits, or a CJK-looking family name). */
  cjk: boolean;
}

const FONT_FILE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}\.(?:ttf|otf|ttc)$/i;
const MIME: Record<string, string> = { ttf: "font/ttf", otf: "font/otf", ttc: "font/collection" };
/** OS/2 ulCodePageRange1 bits: 17 JIS/Japan, 18 Chinese simplified, 19 Korean Wansung, 20 Chinese traditional, 21 Korean Johab. */
const CJK_CODEPAGES = 0b111111 << 17;

// ---------------------------------------------------------------------------------------------- sfnt reader

const SEPARATORS = [" ", "-", "_"];
const MODIFIERS = ["extra", "ext", "ex", "x", "semi", "sem", "sm", "demi", "dem", "ultra"];
const SUFFIXES = [
  "normal", "italic", "oblique", "slanted", "thin", "th", "hairline", "light", "lt", "regular", "medium", "med",
  "md", "bold", "bd", "demi", "extb", "black", "blk", "bk", "heavy", "narrow", "condensed", "cond", "cn", "cd",
  "compressed", "expanded", "exp",
];

/** Port of Typst's `typographic_family`: trims trailing style words ("Atma Light" -> "Atma"). Exported for tests. */
export function typographicFamily(input: string): string {
  const family = input.trim().replace(/^\.+/, "");
  const lower = family.replace(/[A-Z]/g, (c) => c.toLowerCase());
  let len = Number.POSITIVE_INFINITY;
  let trimmed = lower;
  while (trimmed.length < len) {
    len = trimmed.length;
    let t = trimmed;
    let shortened = false;
    for (let s = SUFFIXES.find((x) => t.endsWith(x)); s !== undefined; s = SUFFIXES.find((x) => t.endsWith(x))) {
      shortened = true;
      t = t.slice(0, t.length - s.length);
    }
    if (!shortened) break;
    const sep = SEPARATORS.find((x) => t.endsWith(x));
    if (sep !== undefined) { t = t.slice(0, -1); trimmed = t; }
    const mod = MODIFIERS.find((x) => t.endsWith(x));
    if (mod !== undefined) {
      const rest = t.slice(0, t.length - mod.length);
      if (SEPARATORS.some((x) => rest.endsWith(x))) trimmed = rest.slice(0, -1);
    }
  }
  return family.slice(0, len);
}

type Reader = (offset: number, length: number) => Promise<DataView>;

function utf16be(v: DataView, off: number, len: number): string {
  let s = "";
  for (let i = 0; i + 1 < len; i += 2) s += String.fromCharCode(v.getUint16(off + i));
  return s;
}

/** Decode a name record: Windows/Unicode platforms are UTF-16BE, Macintosh Roman is treated as latin1. */
function decodeName(v: DataView, platform: number, off: number, len: number): string {
  if (platform === 0 || platform === 3) return utf16be(v, off, len);
  let s = "";
  for (let i = 0; i < len; i++) s += String.fromCharCode(v.getUint8(off + i));
  return s;
}

/** Parse the faces of one sfnt starting at `base` (0 for plain fonts, the member offset inside a .ttc). */
async function readFace(read: Reader, base: number): Promise<Omit<DefaultFont, "file" | "size"> | null> {
  const head = await read(base, 12);
  const numTables = head.getUint16(4);
  if (numTables === 0 || numTables > 256) return null;
  const dir = await read(base + 12, numTables * 16);
  const tables = new Map<string, { offset: number; length: number }>();
  for (let i = 0; i < numTables; i++) {
    const tag = String.fromCharCode(dir.getUint8(i * 16), dir.getUint8(i * 16 + 1), dir.getUint8(i * 16 + 2), dir.getUint8(i * 16 + 3));
    tables.set(tag, { offset: dir.getUint32(i * 16 + 8), length: dir.getUint32(i * 16 + 12) });
  }

  const nameTable = tables.get("name");
  if (!nameTable || nameTable.length < 6 || nameTable.length > 4 * 1024 * 1024) return null;
  const name = await read(nameTable.offset, nameTable.length);
  const count = name.getUint16(2);
  const strings = name.getUint16(4);
  const best = new Map<number, { rank: number; value: string }>();
  for (let i = 0; i < count; i++) {
    const r = 6 + i * 12;
    if (r + 12 > name.byteLength) break;
    const platform = name.getUint16(r), id = name.getUint16(r + 6);
    const len = name.getUint16(r + 8), off = strings + name.getUint16(r + 10);
    if (![1, 4, 6].includes(id) || off + len > name.byteLength) continue;
    // Like Typst (`find_name`): the first record with this id in table order wins, whatever its platform.
    if (best.has(id)) continue;
    const value = decodeName(name, platform, off, len).trim();
    if (value) best.set(id, { rank: 0, value });
  }
  // Mirror Typst (typst-library `text/font/book.rs`): the family is name ID 1 with style words trimmed (NOT the
  // typographic family 16), overridden per PostScript name by a small exception table; style/weight likewise.
  const exception = FONT_EXCEPTIONS[best.get(6)?.value ?? ""];
  const rawFamily = best.get(1)?.value;
  const family = exception?.family ?? (rawFamily ? typographicFamily(rawFamily) : undefined);
  if (!family) return null;
  const full = (best.get(4)?.value ?? "").toLowerCase();

  let weight = 400;
  let italic = full.includes("italic");
  let oblique = /oblique|slanted/.test(full);
  let cjk = false;
  const os2 = tables.get("OS/2");
  if (os2 && os2.length >= 64) {
    const o = await read(os2.offset, Math.min(os2.length, 86));
    const wc = o.getUint16(4);
    if (wc >= 1 && wc <= 1000) weight = wc;
    const sel = o.getUint16(62);
    if (sel & 1) italic = true;
    if (sel & (1 << 9)) oblique = true;
    if (o.getUint16(0) >= 1 && o.byteLength >= 82) cjk = (o.getUint32(78) & CJK_CODEPAGES) !== 0;
  }
  if (!italic) {
    const hd = tables.get("head");
    if (hd && hd.length >= 46 && ((await read(hd.offset + 44, 2)).getUint16(0) & 2)) italic = true;
  }
  if (exception?.weight) weight = exception.weight;
  const style = exception?.style ?? (italic ? "italic" : oblique ? "oblique" : "normal");
  if (!cjk) cjk = /\b(?:CJK|SC|TC|HK|JP|KR)\b|[　-鿿가-힯]/.test(family);
  return { family, style, weight, cjk };
}

/** Faces contained in a font file: one for ttf/otf, all members for ttc. Returns [] for unreadable files. */
export async function readFontFile(path: string): Promise<Omit<DefaultFont, "file" | "size">[]> {
  const file = Bun.file(path);
  const read: Reader = async (offset, length) => {
    const buf = await file.slice(offset, offset + length).arrayBuffer();
    if (buf.byteLength < length) throw new Error("truncated font");
    return new DataView(buf);
  };
  const magic = (await read(0, 4)).getUint32(0);
  let offsets: number[];
  if (magic === 0x74746366 /* ttcf */) {
    const n = (await read(8, 4)).getUint32(0);
    if (n < 1 || n > 64) return [];
    const list = await read(12, n * 4);
    offsets = Array.from({ length: n }, (_, i) => list.getUint32(i * 4));
  } else if (magic === 0x00010000 || magic === 0x4f54544f /* OTTO */ || magic === 0x74727565 /* true */) {
    offsets = [0];
  } else {
    return [];
  }
  const faces: Omit<DefaultFont, "file" | "size">[] = [];
  for (const base of offsets) {
    const face = await readFace(read, base).catch(() => null);
    if (face) faces.push(face);
  }
  return faces;
}

// ---------------------------------------------------------------------------------------------- directory scan + routes

/** Scan the top level of `dir` for font files (subdirectories such as `licenses/` are ignored). */
export async function scanFontDir(dir: string): Promise<DefaultFont[]> {
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => FONT_FILE.test(n)).sort();
  const out: DefaultFont[] = [];
  for (const file of names) {
    const path = join(dir, file);
    try {
      const size = (await stat(path)).size;
      for (const face of await readFontFile(path)) out.push({ ...face, file, size });
    } catch (e) {
      log.warn("fonts: skipping unreadable font file", { file, error: (e as Error).message });
    }
  }
  return out.sort((a, b) => a.family.localeCompare(b.family) || a.weight - b.weight || a.style.localeCompare(b.style) || a.file.localeCompare(b.file));
}

/** `GET /api/fonts/default` (catalog of the font pack) and `GET /api/fonts/files/:file` (the font bytes). */
export function mountFonts(app: Hono, config: Pick<AppConfig, "fontDir">) {
  const dir = config.fontDir;
  // Scanned once, in the background, at startup; the pack is baked into the image and does not change at runtime.
  const catalog: Promise<DefaultFont[]> = dir
    ? scanFontDir(dir).then(
        (fonts) => { log.info("fonts: font pack loaded", { dir, faces: fonts.length, files: new Set(fonts.map((f) => f.file)).size }); return fonts; },
        (e) => { log.warn("fonts: cannot scan FONT_DIR", { dir, error: (e as Error).message }); return []; },
      )
    : Promise.resolve([]);

  app.get("/api/fonts/default", async (c) => {
    c.header("cache-control", "public, max-age=3600");
    return c.json(await catalog);
  });

  app.on(["GET", "HEAD"], "/api/fonts/files/:file", async (c) => {
    const name = c.req.param("file");
    // Strict whitelist: a plain file name that was found by the startup scan (no traversal, no subdirectories).
    const known = FONT_FILE.test(name) && dir ? (await catalog).find((f) => f.file === name) : undefined;
    if (!known || !dir) throw new NotFoundError("Font not found");
    const file = Bun.file(join(dir, name));
    const info = await stat(join(dir, name)).catch(() => null);
    if (!info?.isFile()) throw new NotFoundError("Font not found");

    const etag = `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
    const headers = new Headers({
      "content-type": MIME[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream",
      "cache-control": "public, max-age=31536000, immutable",
      etag,
      "accept-ranges": "bytes",
    });
    if (c.req.header("if-none-match")?.split(",").some((t) => t.trim() === etag)) return new Response(null, { status: 304, headers });

    const range = parseRange(c.req.header("range"), info.size);
    if (range === "unsat") {
      headers.set("content-range", `bytes */${info.size}`);
      return new Response(null, { status: 416, headers });
    }
    if (range) {
      headers.set("content-range", `bytes ${range.start}-${range.end}/${info.size}`);
      headers.set("content-length", String(range.end - range.start + 1));
      return new Response(c.req.method === "HEAD" ? null : new Uint8Array(await file.slice(range.start, range.end + 1).arrayBuffer()), { status: 206, headers });
    }
    headers.set("content-length", String(info.size));
    return new Response(c.req.method === "HEAD" ? null : file, { headers });
  });
}
