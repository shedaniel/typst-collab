import { Zip, ZipDeflate, ZipPassThrough, unzipSync } from "fflate";
import { MAX_ASSET_BYTES, MAX_TEXT_BYTES, isTextPath, tryNormalizePath, type AssetMeta } from "@typst-collab/shared";
import type { ProjectStore } from "../context";
import { TooLargeError, ValidationError } from "./errors";

const MAX_ENTRIES = 10_000;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;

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
}

/** Parse a ZIP into project entries: strips a single wrapping folder, ignores junk, enforces size limits. */
export function parseZip(data: Uint8Array): ImportedProject {
  let total = 0, count = 0;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(data, {
      filter(f) {
        total += f.originalSize;
        if (++count > MAX_ENTRIES) throw new TooLargeError(`ZIP has too many entries (max ${MAX_ENTRIES})`);
        if (total > MAX_TOTAL_BYTES) throw new TooLargeError("ZIP expands to too much data");
        return true;
      },
    });
  } catch (e) {
    if (e instanceof TooLargeError) throw e;
    throw new ValidationError("Not a valid ZIP archive");
  }
  const junk = (n: string) => n.split("/").some((s) => s === "__MACOSX" || s === ".DS_Store" || s === "Thumbs.db");
  const names = Object.keys(entries).filter((n) => !junk(n));
  // single top-level folder wrapping everything -> strip it
  const tops = new Set(names.map((n) => n.split("/")[0]));
  const strip = tops.size === 1 && names.every((n) => n.includes("/")) ? `${[...tops][0]}/` : "";

  const res: ImportedProject = { files: {}, assets: {}, dirs: [], skipped: [] };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (const name of names) {
    const data = entries[name]!;
    const isDir = name.endsWith("/");
    const path = tryNormalizePath(strip ? name.slice(strip.length) : name);
    if (!path) { if (!isDir && name !== strip) res.skipped.push(name); continue; }
    if (isDir) { res.dirs.push(path); continue; }
    if (isTextPath(path)) {
      try {
        if (data.length > MAX_TEXT_BYTES) throw new Error("too large");
        res.files[path] = decoder.decode(data);
      } catch { res.skipped.push(name); }
    } else if (data.length <= MAX_ASSET_BYTES) res.assets[path] = data;
    else res.skipped.push(name);
  }
  return res;
}
