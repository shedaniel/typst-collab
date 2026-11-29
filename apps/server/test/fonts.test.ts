import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { loadConfig } from "../src/core/config";
import { readFontFile, scanFontDir, typographicFamily } from "../src/core/fonts";
import { tinymistSettings } from "../src/lsp/settings";
import { makeCore, type TestCore } from "./helpers";

// ---- minimal synthetic sfnt fonts (head + OS/2 + name only; enough for the reader)
interface Spec { family: string; style?: string; weight?: number; italic?: boolean; cjkCodePage?: boolean; typographic?: boolean; psName?: string; rawFamily?: string }

function nameTable(s: Spec): Uint8Array {
  const recs: [number, string][] = s.typographic
    ? [[1, `${s.family} ${s.style}`], [2, "Regular"], [16, s.family], [17, s.style ?? "Regular"]]
    : [[1, s.rawFamily ?? s.family], [2, s.style ?? "Regular"]];
  if (s.psName) recs.push([6, s.psName]);
  const strings = recs.map(([, v]) => { const b = new Uint8Array(v.length * 2); v.split("").forEach((ch, i) => { b[i * 2] = ch.charCodeAt(0) >> 8; b[i * 2 + 1] = ch.charCodeAt(0) & 255; }); return b; });
  const head = 6 + recs.length * 12;
  const out = new Uint8Array(head + strings.reduce((n, b) => n + b.length, 0));
  const v = new DataView(out.buffer);
  v.setUint16(2, recs.length); v.setUint16(4, head);
  let off = 0;
  recs.forEach(([id], i) => {
    const r = 6 + i * 12;
    v.setUint16(r, 3); v.setUint16(r + 2, 1); v.setUint16(r + 4, 0x409); v.setUint16(r + 6, id);
    v.setUint16(r + 8, strings[i].length); v.setUint16(r + 10, off);
    out.set(strings[i], head + off); off += strings[i].length;
  });
  return out;
}

function os2Table(s: Spec): Uint8Array {
  const out = new Uint8Array(86);
  const v = new DataView(out.buffer);
  v.setUint16(0, 1); v.setUint16(4, s.weight ?? 400); v.setUint16(62, s.italic ? 1 : 0x40);
  v.setUint32(78, s.cjkCodePage ? 1 << 18 : 1);
  return out;
}

/** Bytes of one sfnt whose table offsets are absolute for a member starting at `base` of the final file. */
function sfnt(s: Spec, base: number): Uint8Array {
  const tables: [string, Uint8Array][] = [["OS/2", os2Table(s)], ["head", new Uint8Array(54)], ["name", nameTable(s)]];
  const dirLen = 12 + tables.length * 16;
  let pos = base + dirLen;
  const total = dirLen + tables.reduce((n, [, t]) => n + t.length, 0);
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x00010000); v.setUint16(4, tables.length);
  tables.forEach(([tag, data], i) => {
    const r = 12 + i * 16;
    for (let k = 0; k < 4; k++) out[r + k] = tag.charCodeAt(k);
    v.setUint32(r + 8, pos); v.setUint32(r + 12, data.length);
    out.set(data, pos - base); pos += data.length;
  });
  return out;
}

function ttf(s: Spec) { return sfnt(s, 0); }
/** Trailing glyph-like bytes (ignored by the reader) so the file is big and compressible enough to be encoded. */
function padded(font: Uint8Array) {
  const out = new Uint8Array(font.length + 20_000);
  out.set(font);
  for (let i = font.length; i < out.length; i++) out[i] = (i * 7) % 61;
  return out;
}
function ttc(specs: Spec[]) {
  const headLen = 12 + specs.length * 4;
  const parts: Uint8Array[] = [];
  let off = headLen;
  const offsets: number[] = [];
  for (const s of specs) { const f = sfnt(s, off); offsets.push(off); parts.push(f); off += f.length; }
  const out = new Uint8Array(off);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x74746366); v.setUint32(4, 0x00010000); v.setUint32(8, specs.length);
  offsets.forEach((o, i) => v.setUint32(12 + i * 4, o));
  let p = headLen;
  for (const f of parts) { out.set(f, p); p += f.length; }
  return out;
}

let dir: string;
let core: TestCore;
let dataDir: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "typst-collab-fonts-"));
  writeFileSync(join(dir, "Sans-Regular.ttf"), ttf({ family: "Test Sans" }));
  writeFileSync(join(dir, "Pad-Regular.ttf"), padded(ttf({ family: "Test Pad" })));
  writeFileSync(join(dir, "Sans-BoldItalic.otf"), ttf({ family: "Test Sans", style: "Bold Italic", weight: 700, italic: true, typographic: true }));
  writeFileSync(join(dir, "Han.ttc"), ttc([{ family: "Test Han SC", cjkCodePage: true }, { family: "Test Han JP", cjkCodePage: true, weight: 700 }]));
  writeFileSync(join(dir, "notes.txt"), "not a font");
  writeFileSync(join(dir, "Broken.ttf"), new Uint8Array(40));
  mkdirSync(join(dir, "licenses"));
  writeFileSync(join(dir, "licenses", "Secret.ttf"), ttf({ family: "Hidden" }));
  dataDir = mkdtempSync(join(tmpdir(), "typst-collab-fonts-data-"));
  core = await makeCore({ dir: dataDir, config: { ...loadConfig({ DATA_DIR: dataDir, FONT_DIR: dir }) } });
});
afterAll(() => { core.cleanup(); rmSync(dir, { recursive: true, force: true }); rmSync(dataDir, { recursive: true, force: true }); });

describe("sfnt name reader", () => {
  test("family, style, weight from name/OS2/head", async () => {
    expect(await readFontFile(join(dir, "Sans-Regular.ttf"))).toEqual([{ family: "Test Sans", style: "normal", weight: 400, cjk: false }]);
    expect(await readFontFile(join(dir, "Sans-BoldItalic.otf"))).toEqual([{ family: "Test Sans", style: "italic", weight: 700, cjk: false }]);
  });
  test("family names follow Typst: name ID 1 with style words trimmed, plus its exception table", async () => {
    const f = join(dir, "ncm.otf");
    writeFileSync(f, ttf({ family: "x", rawFamily: "NewComputerModernSans10", psName: "NewCMSans10-Book", weight: 400 }));
    expect(await readFontFile(f)).toEqual([{ family: "New Computer Modern Sans", style: "normal", weight: 450, cjk: false }]);
    writeFileSync(f, ttf({ family: "x", rawFamily: "NewComputerModern10", psName: "NewCM10-Book" }));
    expect(await readFontFile(f)).toEqual([{ family: "New Computer Modern", style: "normal", weight: 450, cjk: false }]);
    rmSync(f);
  });
  test("typographicFamily (port of Typst's trim_styles)", () => {
    expect(typographicFamily("Atma Light")).toBe("Atma");
    expect(typographicFamily("noto sans mono cond sembd")).toBe("noto sans mono");
    expect(typographicFamily("Times New Roman")).toBe("Times New Roman");
    expect(typographicFamily("IBM Plex Sans Medm")).toBe("IBM Plex Sans Medm");
    expect(typographicFamily("Inter Display ExtraBold")).toBe("Inter Display");
    expect(typographicFamily(".SF NS Bold")).toBe("SF NS");
  });
  test("ttc yields every face; CJK from code page bits", async () => {
    const faces = await readFontFile(join(dir, "Han.ttc"));
    expect(faces.map((f) => f.family)).toEqual(["Test Han SC", "Test Han JP"]);
    expect(faces.every((f) => f.cjk)).toBe(true);
  });
  test("garbage is ignored", async () => {
    expect(await readFontFile(join(dir, "Broken.ttf"))).toEqual([]);
  });
});

describe("GET /api/fonts/default", () => {
  test("lists faces of the top level only, sorted", async () => {
    const res = await core.app.request("/api/fonts/default");
    expect(res.status).toBe(200);
    const list = (await res.json()) as Awaited<ReturnType<typeof scanFontDir>>;
    expect(list.map((f) => `${f.family}/${f.weight}/${f.style}/${f.file}`)).toEqual([
      "Test Han JP/700/normal/Han.ttc",
      "Test Han SC/400/normal/Han.ttc",
      "Test Pad/400/normal/Pad-Regular.ttf",
      "Test Sans/400/normal/Sans-Regular.ttf",
      "Test Sans/700/italic/Sans-BoldItalic.otf",
    ]);
    expect(list.find((f) => f.family === "Test Han SC")).toMatchObject({ cjk: true, size: expect.any(Number) });
    expect(list.find((f) => f.family === "Test Sans")?.cjk).toBe(false);
  });

  test("empty without a FONT_DIR", async () => {
    const dd = mkdtempSync(join(tmpdir(), "typst-collab-fonts-none-"));
    const c = await makeCore({ dir: dd, config: { ...loadConfig({ DATA_DIR: dd, FONT_DIR: "" }) } });
    try {
      expect(await (await c.app.request("/api/fonts/default")).json()).toEqual([]);
      expect((await c.app.request("/api/fonts/files/Sans-Regular.ttf")).status).toBe(404);
    } finally { c.cleanup(); rmSync(dd, { recursive: true, force: true }); }
  });
});

describe("GET /api/fonts/files/:file", () => {
  const get = (name: string, init?: RequestInit) => core.app.request(`/api/fonts/files/${name}`, init);

  test("serves bytes with immutable caching and ETag", async () => {
    const res = await get("Sans-Regular.ttf");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("font/ttf");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(ttf({ family: "Test Sans" }));
    expect((await get("Han.ttc")).headers.get("content-type")).toBe("font/collection");
    const etag = res.headers.get("etag")!;
    expect(etag).toBeTruthy();
    const cached = await get("Sans-Regular.ttf", { headers: { "if-none-match": etag } });
    expect(cached.status).toBe(304);
  });

  test("negotiates br > gzip > identity; Range stays identity; ETag is shared by every encoding", async () => {
    const raw = padded(ttf({ family: "Test Pad" }));
    const enc = (e: string) => get("Pad-Regular.ttf", { headers: { "accept-encoding": e } });
    const br = await enc("gzip, deflate, br");
    expect(br.headers.get("content-encoding")).toBe("br");
    expect(br.headers.get("vary")).toBe("Accept-Encoding");
    expect(br.headers.get("content-type")).toBe("font/ttf");
    const brBytes = new Uint8Array(await br.arrayBuffer());
    expect(Number(br.headers.get("content-length"))).toBe(brBytes.length);
    expect(brBytes.length).toBeLessThan(raw.length / 4);
    expect(new Uint8Array(brotliDecompressSync(brBytes))).toEqual(raw);

    const gz = await enc("gzip");
    expect(gz.headers.get("content-encoding")).toBe("gzip");
    expect(new Uint8Array(gunzipSync(new Uint8Array(await gz.arrayBuffer())))).toEqual(raw);

    const plain = await get("Pad-Regular.ttf");
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(plain.headers.get("vary")).toBe("Accept-Encoding");
    expect(Number(plain.headers.get("content-length"))).toBe(raw.length);
    expect(new Uint8Array(await plain.arrayBuffer())).toEqual(raw);
    expect((await enc("br;q=0, gzip;q=0")).headers.get("content-encoding")).toBeNull();

    const etag = br.headers.get("etag")!;
    expect(gz.headers.get("etag")).toBe(etag);
    expect((await get("Pad-Regular.ttf", { headers: { "accept-encoding": "br", "if-none-match": etag } })).status).toBe(304);

    // Range wins over compression: exact identity bytes
    const part = await get("Pad-Regular.ttf", { headers: { "accept-encoding": "br, gzip", range: "bytes=100-199" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-encoding")).toBeNull();
    expect(part.headers.get("content-range")).toBe(`bytes 100-199/${raw.length}`);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(raw.slice(100, 200));
  });

  test("Range requests", async () => {
    const whole = ttf({ family: "Test Sans" });
    const res = await get("Sans-Regular.ttf", { headers: { range: "bytes=4-11" } });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 4-11/${whole.length}`);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(whole.slice(4, 12));
    expect((await get("Sans-Regular.ttf", { headers: { range: `bytes=${whole.length + 5}-` } })).status).toBe(416);
  });

  test("strict file names", async () => {
    for (const bad of ["..%2Fsecret.ttf", "%2e%2e%2fpackage.json", "licenses%2FSecret.ttf", "notes.txt", "Broken.ttf", "missing.ttf", ".hidden.ttf", "a%00.ttf", "x.TTF.exe"]) {
      expect((await get(bad)).status).toBe(404);
    }
  });
});

describe("config + settings", () => {
  test("FONT_DIR resolution", () => {
    expect(loadConfig({ FONT_DIR: "/opt/fonts" }).fontDir).toBe("/opt/fonts");
    expect(loadConfig({ FONT_DIR: "" }).fontDir).toBeNull();
  });
  test("tinymist gets project fonts first, then the pack", () => {
    expect(tinymistSettings("/w", {}, "/pack").fontPaths).toEqual(["/w/fonts", "/pack"]);
    expect(tinymistSettings("/w", {}, null).fontPaths).toEqual(["/w/fonts"]);
    expect(tinymistSettings("/w", { fontPaths: ["/evil"] }, "/pack").fontPaths).toEqual(["/w/fonts", "/pack"]);
  });
});
