import { Unzip, UnzipInflate, UnzipPassThrough, Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { MAX_ASSET_BYTES, MAX_TEXT_BYTES, isTextPath, tryNormalizePath, type AssetMeta } from "@typst-collab/shared";
import type { ProjectStore } from "../context";
import { TooLargeError, ValidationError } from "./errors";
import { memorySource, type ByteSource } from "./multipart";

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

/** One archive entry once its data was read. */
interface RawEntry {
  name: string;
  dir: boolean;
  /** Real (inflated) size. */
  size: number;
  /** The data, only for entries `keep()` asked for (and not too large). */
  bytes: Uint8Array | null;
  /** Bigger than any file we keep: skipped (reported to the user). */
  tooLarge: boolean;
  /** sha256 of the data (`hash` option; computed while it streams in, so storing it never needs another pass over a big buffer). */
  sha256?: string;
}

/** The archive is fed to the inflater in slices of this size, so the caller can interleave (async) work between batches of finished entries. */
const ZIP_SLICE = 4 * 1024 * 1024;

/**
 * Inflate an archive as a stream and enforce every limit on the bytes actually produced (declared sizes are never trusted): total real size,
 * entry count, expansion ratio, path depth/length. Yields the entries that finished in each slice; `keep(name)` selects the entries whose
 * data is retained (everything else is counted and dropped as it streams by).
 */
function* unzipBatches(src: ByteSource, L: ZipLimits, o: { keep: (name: string) => boolean; hash?: boolean }): Generator<RawEntry[]> {
  const dataLength = src.size;
  const magic = src.read(0, 2);
  if (dataLength < 22 || magic[0] !== 0x50 || magic[1] !== 0x4b) throw new ValidationError("Not a valid ZIP archive");
  let total = 0, entries = 0;
  let failure: Error | null = null;
  const fail = (e: Error): never => { failure ??= e; throw e; };
  const cap = Math.max(MAX_TEXT_BYTES, L.maxAssetBytes);
  let batch: RawEntry[] = [];

  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);
  unzip.onfile = (f) => {
    if (++entries > L.maxEntries) fail(new TooLargeError(`ZIP has too many entries (max ${L.maxEntries})`));
    const name = f.name;
    if (name.length > 1024 || name.split("/").length > L.maxDepth + 1) fail(new ValidationError("ZIP contains a path that is too long or nested too deeply"));
    if (name.endsWith("/")) { batch.push({ name, dir: true, size: 0, bytes: null, tooLarge: false }); return; }
    const keep = o.keep(name);
    const hasher = keep && o.hash ? new Bun.CryptoHasher("sha256") : null;
    // one buffer per kept entry, sized from the header's hint (a lie only costs a regrow / a smaller copy), instead of a chunk list + concat (2x)
    let buf: Uint8Array | null = keep ? new Uint8Array(Math.min(f.originalSize ?? 0, cap)) : null;
    let size = 0;
    f.ondata = (err, chunk, final) => {
      if (err) fail(new ValidationError("Not a valid ZIP archive"));
      total += chunk.length;
      size += chunk.length;
      if (total > L.maxTotalBytes) fail(L.totalExceeded());
      if (total > L.bombFloorBytes && total / Math.max(1, dataLength) > L.maxRatio) fail(new TooLargeError("ZIP looks like a decompression bomb (it expands far beyond its size)"));
      if (size > cap) buf = null;
      else if (buf) {
        if (size > buf.length) { const bigger = new Uint8Array(Math.min(cap, Math.max(size, buf.length * 2, 64 * 1024))); bigger.set(buf.subarray(0, size - chunk.length)); buf = bigger; }
        buf.set(chunk, size - chunk.length);
        hasher?.update(chunk);
      }
      if (final) {
        const tooLarge = size > cap;
        const bytes = buf && !tooLarge ? (buf.length - size > 1024 * 1024 ? buf.slice(0, size) : buf.subarray(0, size)) : null;
        batch.push({ name, dir: false, size, bytes, tooLarge, sha256: bytes && hasher ? hasher.digest("hex") : undefined });
        buf = null;
      }
    };
    f.start();
  };
  for (let off = 0; off < dataLength; off += ZIP_SLICE) {
    const end = Math.min(off + ZIP_SLICE, dataLength);
    // (the inflater keeps views of what it was pushed while a header spans two slices: a recycled scratch buffer must be copied)
    const view = src.read(off, end - off);
    try {
      unzip.push(src.volatile ? view.slice() : view, end >= dataLength);
    } catch (e) {
      if (failure) throw failure;
      if (e instanceof TooLargeError || e instanceof ValidationError) throw e;
      throw new ValidationError("Not a valid ZIP archive");
    }
    if (failure) throw failure;
    if (batch.length) { const done = batch; batch = []; yield done; }
  }
}

const asSource = (d: Uint8Array | ByteSource): ByteSource => (d instanceof Uint8Array ? memorySource(d) : d);
const junk = (n: string) => n.split("/").some((s) => s === "__MACOSX" || s === ".DS_Store" || s === "Thumbs.db");

/** Entries the first pass keeps in memory: text files (small by definition); assets are only counted. */
const isTextEntry = (name: string) => { const p = tryNormalizePath(name); return !!p && isTextPath(p); };

/** What an archive contains, decided from the entries (single wrapping folder stripped, junk and invalid names skipped, limits applied). */
function classify(entries: RawEntry[], L: ZipLimits, assetBytes: (e: RawEntry) => Uint8Array | null): { project: ImportedProject; assetEntries: Map<string, string> } {
  const byName = new Map(entries.map((e) => [e.name, e]));
  const names = [...byName.keys()].filter((n) => !junk(n));
  // single top-level folder wrapping everything -> strip it
  const tops = new Set(names.map((n) => n.split("/")[0]));
  const strip = tops.size === 1 && names.every((n) => n.includes("/")) ? `${[...tops][0]}/` : "";

  const res: ImportedProject = { files: {}, assets: {}, dirs: [], skipped: [], totalBytes: 0, fileCount: 0 };
  const assetEntries = new Map<string, string>(); // project path -> archive entry name
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (const name of names) {
    const e = byName.get(name)!;
    const path = tryNormalizePath(strip ? name.slice(strip.length) : name);
    if (!path) { if (!e.dir && name !== strip) res.skipped.push(name); continue; }
    if (e.dir) { res.dirs.push(path); continue; }
    if (e.tooLarge) { res.skipped.push(name); continue; }
    if (isTextPath(path)) {
      try {
        if (!e.bytes || e.size > MAX_TEXT_BYTES) throw new Error("too large");
        res.files[path] = decoder.decode(e.bytes);
      } catch { res.skipped.push(name); continue; }
    } else if (e.size <= L.maxAssetBytes) {
      const bytes = assetBytes(e);
      if (bytes) res.assets[path] = bytes;
      assetEntries.set(path, name);
    } else { res.skipped.push(name); continue; }
    res.totalBytes += e.size;
    if (++res.fileCount > L.maxFiles && L.maxFiles > 0) throw L.tooManyFiles();
  }
  return { project: res, assetEntries };
}

/**
 * Parse a ZIP into project entries, everything in memory (assets included). The archive is inflated as a STREAM and every limit is enforced
 * on the bytes actually produced, so a header that lies about sizes (or a bomb that compresses 1000:1) is stopped as soon as the budget is
 * crossed. Strips a single wrapping folder, ignores junk, skips invalid or oversized entries. The import route uses `planZip` + `readZipAssets`
 * instead, which never holds more than one asset at a time.
 */
export function parseZip(data: Uint8Array | ByteSource, limits: Partial<ZipLimits> = {}): ImportedProject {
  const L: ZipLimits = { ...DEFAULT_ZIP_LIMITS, ...limits };
  const entries: RawEntry[] = [];
  for (const batch of unzipBatches(asSource(data), L, { keep: () => true })) entries.push(...batch);
  return classify(entries, L, (e) => e.bytes).project;
}

/** An import decided by a first pass over the archive: text files in full, assets as (path -> archive entry) only. */
export interface ZipPlan extends Omit<ImportedProject, "assets"> {
  /** Project path -> archive entry name. */
  assets: Map<string, string>;
}

/** First pass: validates the archive against every limit and returns what would be imported, without keeping any asset data. */
export function planZip(data: Uint8Array | ByteSource, limits: Partial<ZipLimits> = {}): ZipPlan {
  const L: ZipLimits = { ...DEFAULT_ZIP_LIMITS, ...limits };
  const entries: RawEntry[] = [];
  for (const batch of unzipBatches(asSource(data), L, { keep: isTextEntry })) entries.push(...batch);
  const { project, assetEntries } = classify(entries, L, () => null);
  return { ...project, assets: assetEntries };
}

/**
 * Second pass: inflate the archive again and hand every planned asset to `each` as soon as it is complete (with its sha256, computed while it
 * streamed in). `each` is awaited between slices, so at most the entries that finished within one slice (typically one big asset or a few small
 * ones) are in memory next to the archive itself.
 */
export async function readZipAssets(data: Uint8Array | ByteSource, plan: ZipPlan, each: (path: string, bytes: Uint8Array, sha256: string) => Promise<void>, limits: Partial<ZipLimits> = {}): Promise<void> {
  const L: ZipLimits = { ...DEFAULT_ZIP_LIMITS, ...limits };
  const byEntry = new Map<string, string>([...plan.assets].map(([path, name]) => [name, path]));
  for (const batch of unzipBatches(asSource(data), L, { keep: (name) => byEntry.has(name), hash: true })) {
    const ready = batch.filter((e) => e.bytes && e.sha256 && byEntry.has(e.name));
    for (let i = 0; i < ready.length; i += 4) await Promise.all(ready.slice(i, i + 4).map((e) => each(byEntry.get(e.name)!, e.bytes!, e.sha256!)));
  }
}
