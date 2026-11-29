import { Unzip, UnzipInflate, UnzipPassThrough, Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { MAX_ASSET_BYTES, MAX_TEXT_BYTES, isTextPath, tryNormalizePath, type AssetMeta } from "@typst-collab/shared";
import type { ProjectStore } from "../context";
import { TooLargeError, ValidationError } from "./errors";

export const MAX_ZIP_ENTRIES = 10_000;
export const MAX_ZIP_TOTAL_BYTES = 512 * 1024 * 1024;

/** Stream a whole project as a ZIP (text deflated, assets stored). Memory use is bounded by one asset chunk. */
export function exportZip(store: ProjectStore, projectId: string, all: { files: Record<string, string>; assets: Record<string, AssetMeta> }): ReadableStream<Uint8Array> {
  const out: Uint8Array[] = [];
  let finished = false;
  let failure: unknown;
  const zip = new Zip((err, chunk, final) => {
    if (err) failure = err;
    else { out.push(chunk); if (final) finished = true; }
  });

  async function* feed() {
    const mtime = Date.now();
    for (const [path, text] of Object.entries(all.files)) {
      const f = new ZipDeflate(path, { level: 6 });
      f.mtime = mtime;
      zip.add(f);
      f.push(new TextEncoder().encode(text), true);
      yield;
    }
    for (const path of Object.keys(all.assets)) {
      const a = await store.getAsset(projectId, path);
      if (!a) continue; // blob vanished: skip rather than abort the whole export
      const f = new ZipPassThrough(path);
      f.mtime = mtime;
      zip.add(f);
      for await (const chunk of a.body as unknown as AsyncIterable<Uint8Array>) { f.push(chunk, false); yield; }
      f.push(new Uint8Array(0), true);
      yield;
    }
    zip.end();
  }
  const it = feed();
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        while (!out.length && !finished && !failure) { const r = await it.next(); if (r.done) break; }
        if (failure) throw failure;
        for (const chunk of out.splice(0)) c.enqueue(chunk);
        if (finished && !out.length) c.close();
      } catch (e) {
        c.error(e);
      }
    },
  });
}

export interface ImportedProject {
  files: Record<string, string>;
  assets: Record<string, Uint8Array>;
  dirs: string[];
  skipped: string[];
  /** Real decompressed bytes of everything kept. */
  totalBytes: number;
  /** Text files + assets kept. */
  fileCount: number;
}

export interface ZipLimits {
  /** Archive entries (files and folders), counted as they are read. */
  maxEntries: number;
  /** REAL decompressed bytes of the whole archive (declared sizes are never trusted). */
  maxTotalBytes: number;
  /** Text files + assets that may end up in the project (0 = unlimited). */
  maxFiles: number;
  /** An archive that expands by more than this factor (once past `bombFloorBytes`) is a zip bomb. */
  maxRatio: number;
  bombFloorBytes: number;
  /** Folder depth of a path. */
  maxDepth: number;
  /** Largest single asset kept (bigger entries are skipped and reported). */
  maxAssetBytes: number;
  /** Errors for the two budget limits (so the caller can say "storage" or "file limit"). */
  totalExceeded: () => Error;
  tooManyFiles: () => Error;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: MAX_ZIP_ENTRIES, maxTotalBytes: MAX_ZIP_TOTAL_BYTES, maxFiles: 0, maxRatio: 250, bombFloorBytes: 4 * 1024 * 1024, maxDepth: 32, maxAssetBytes: MAX_ASSET_BYTES,
  totalExceeded: () => new TooLargeError("ZIP expands to too much data"), tooManyFiles: () => new TooLargeError("ZIP has too many files"),
};

/**
 * Parse a ZIP into project entries. The archive is inflated as a STREAM and every limit is enforced on the bytes actually produced, so a
 * header that lies about sizes (or a bomb that compresses 1000:1) is stopped as soon as the budget is crossed: total real size, entry count,
 * kept-file count, expansion ratio, path depth/length. Strips a single wrapping folder, ignores junk, skips invalid or oversized entries.
 */
export function parseZip(data: Uint8Array, limits: Partial<ZipLimits> = {}): ImportedProject {
  const L: ZipLimits = { ...DEFAULT_ZIP_LIMITS, ...limits };
  let total = 0, entries = 0;
  const raw = new Map<string, Uint8Array | null>(); // name -> bytes (null: skipped as too large)
  let failure: Error | null = null;
  const fail = (e: Error): never => { failure ??= e; throw e; };

  if (data.length < 22 || data[0] !== 0x50 || data[1] !== 0x4b) throw new ValidationError("Not a valid ZIP archive");
  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);
  unzip.onfile = (f) => {
    if (++entries > L.maxEntries) fail(new TooLargeError(`ZIP has too many entries (max ${L.maxEntries})`));
    const name = f.name;
    if (name.length > 1024 || name.split("/").length > L.maxDepth + 1) fail(new ValidationError("ZIP contains a path that is too long or nested too deeply"));
    if (name.endsWith("/")) { raw.set(name, new Uint8Array(0)); return; }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const cap = Math.max(MAX_TEXT_BYTES, L.maxAssetBytes);
    f.ondata = (err, chunk, final) => {
      if (err) fail(new ValidationError("Not a valid ZIP archive"));
      total += chunk.length;
      size += chunk.length;
      if (total > L.maxTotalBytes) fail(L.totalExceeded());
      if (total > L.bombFloorBytes && total / Math.max(1, data.length) > L.maxRatio) fail(new TooLargeError("ZIP looks like a decompression bomb (it expands far beyond its size)"));
      if (size <= cap) chunks.push(chunk);
      if (final) {
        if (size > cap) raw.set(name, null);
        else { const out = new Uint8Array(size); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; } raw.set(name, out); }
      }
    };
    f.start();
  };
  try {
    unzip.push(data, true);
  } catch (e) {
    if (failure) throw failure;
    if (e instanceof TooLargeError || e instanceof ValidationError) throw e;
    throw new ValidationError("Not a valid ZIP archive");
  }
  if (failure) throw failure;

  const junk = (n: string) => n.split("/").some((s) => s === "__MACOSX" || s === ".DS_Store" || s === "Thumbs.db");
  const names = [...raw.keys()].filter((n) => !junk(n));
  // single top-level folder wrapping everything -> strip it
  const tops = new Set(names.map((n) => n.split("/")[0]));
  const strip = tops.size === 1 && names.every((n) => n.includes("/")) ? `${[...tops][0]}/` : "";

  const res: ImportedProject = { files: {}, assets: {}, dirs: [], skipped: [], totalBytes: 0, fileCount: 0 };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (const name of names) {
    const bytes = raw.get(name);
    const isDir = name.endsWith("/");
    const path = tryNormalizePath(strip ? name.slice(strip.length) : name);
    if (!path) { if (!isDir && name !== strip) res.skipped.push(name); continue; }
    if (isDir) { res.dirs.push(path); continue; }
    if (!bytes) { res.skipped.push(name); continue; }
    if (isTextPath(path)) {
      try {
        if (bytes.length > MAX_TEXT_BYTES) throw new Error("too large");
        res.files[path] = decoder.decode(bytes);
      } catch { res.skipped.push(name); continue; }
    } else if (bytes.length <= L.maxAssetBytes) res.assets[path] = bytes;
    else { res.skipped.push(name); continue; }
    res.totalBytes += bytes.length;
    if (++res.fileCount > L.maxFiles && L.maxFiles > 0) throw L.tooManyFiles();
  }
  return res;
}
