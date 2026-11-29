import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppConfig } from "../src/context";
import { createApp, type CoreOptions } from "../src/core/app";
import type { BlobInfo, BlobStore } from "../src/core/blobstore";
import { loadAuthConfig } from "../src/auth/config";
import { loadConfig } from "../src/core/config";

process.env.LOG_SILENT ??= "1";

export class MemoryBlobStore implements BlobStore {
  objects = new Map<string, { data: Uint8Array; at: number }>();
  async ready() {}
  async put(key: string, data: Uint8Array) { this.objects.set(key, { data: new Uint8Array(data), at: Date.now() }); }
  async get(key: string, range?: { start: number; end: number }) {
    const o = this.objects.get(key);
    if (!o) return null;
    const bytes = range ? o.data.slice(range.start, range.end + 1) : o.data;
    return new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } });
  }
  async getBytes(key: string) { return this.objects.get(key)?.data ?? null; }
  async delete(keys: string[]) { for (const k of keys) this.objects.delete(k); }
  async list(prefix: string): Promise<BlobInfo[]> {
    return [...this.objects].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, size: o.data.length, lastModified: o.at }));
  }
}

export interface TestCore extends Awaited<ReturnType<typeof createApp>> { blobs: MemoryBlobStore; dir: string; config: AppConfig; cleanup(): void }

/** `env`: extra environment for `loadConfig` (AUTH_MODE defaults to `none` here: the default is `accounts`, but the classic suites test the open server). */
export async function makeCore(all: Partial<CoreOptions> & { dir?: string; env?: Record<string, string> } = {}): Promise<TestCore> {
  const { env: _env, dir: givenDir, ...opts } = all;
  const dir = givenDir ?? mkdtempSync(join(tmpdir(), "typst-collab-test-"));
  const config = opts.config ?? loadConfig({ DATA_DIR: dir, PACKAGE_CACHE_DIR: join(dir, "pkgs"), AUTH_MODE: "none", ...all.env });
  // a config passed in by a test was built with loadConfig's default (accounts): the classic suites test the open server
  if (opts.config && !all.env?.AUTH_MODE) config.auth = loadAuthConfig({ AUTH_MODE: "none" });
  config.auth.hashCost = { memoryCost: 1024, timeCost: 1 }; // cheap argon2 for tests
  const blobs = (opts.blobs as MemoryBlobStore) ?? new MemoryBlobStore();
  const core = await createApp({
    config, blobs, modules: false, ...opts,
    store: { tickMs: 0, docs: { evictAfterMs: 50, compactAfterMs: 20 }, workspace: { debounceMs: 20, lingerMs: 50 }, ...opts.store },
  });
  return { ...core, blobs, dir, config, cleanup: () => { try { core.close(); } catch { /* already closed */ } if (!givenDir) rmSync(dir, { recursive: true, force: true }); } };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(fn: () => boolean | Promise<boolean>, ms = 10_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return; await sleep(10); }
  throw new Error("timed out waiting for condition");
}
