import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CiteLookupResult } from "@typst-collab/shared";
import { authOf } from "../auth";
import type { Mount, ProjectStore } from "../context";
import { AppError, NotFoundError, UpstreamError } from "../core/errors";
import { log } from "../core/log";
import { bibKeys, classify, parseArxiv, parseCrossref, parseOpenLibrary, toResult, type CiteQuery, type CiteRecord } from "./parse";

export const CITE_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 24 * 3_600_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** Generic client identification (no personal/contact data). */
const USER_AGENT = "typst-collab/1.0 (self-hosted collaborative Typst editor; citation lookup)";

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface CiteServiceOptions {
  cacheDir: string;
  fetch?: FetchFn;
  timeoutMs?: number;
}

/** The only upstreams ever contacted; the user input is only ever URL-encoded into their path/query (no SSRF). */
function upstreamUrl(q: CiteQuery): { url: string; host: string } {
  switch (q.type) {
    case "doi": return { url: `https://api.crossref.org/works/${encodeURIComponent(q.id)}`, host: "api.crossref.org" };
    case "arxiv": return { url: `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(q.id)}`, host: "export.arxiv.org" };
    case "isbn": return { url: `https://openlibrary.org/api/books?bibkeys=ISBN:${encodeURIComponent(q.id)}&format=json&jscmd=data`, host: "openlibrary.org" };
  }
}

export function createCiteService(opts: CiteServiceOptions) {
  const doFetch: FetchFn = opts.fetch ?? ((u, i) => fetch(u, i));
  const timeoutMs = opts.timeoutMs ?? CITE_TIMEOUT_MS;
  const inflight = new Map<string, Promise<CiteRecord>>();

  const cachePath = (q: CiteQuery) => join(opts.cacheDir, `${new Bun.CryptoHasher("sha1").update(`${q.type}:${q.id.toLowerCase()}`).digest("hex")}.json`);

  async function readCache(q: CiteQuery): Promise<CiteRecord | null> {
    try {
      const raw = JSON.parse(await readFile(cachePath(q), "utf8")) as { at: number; record: CiteRecord & { verbatim?: string[] } };
      if (Date.now() - raw.at > CACHE_TTL_MS) return null;
      return { ...raw.record, verbatim: new Set(raw.record.verbatim ?? []) };
    } catch {
      return null;
    }
  }

  async function writeCache(q: CiteQuery, record: CiteRecord) {
    try {
      await mkdir(opts.cacheDir, { recursive: true });
      const file = cachePath(q);
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, JSON.stringify({ at: Date.now(), query: q, record: { ...record, verbatim: [...(record.verbatim ?? [])] } }));
      await rename(tmp, file);
    } catch (e) {
      log.warn("cite cache write failed", { error: e });
    }
  }

  async function fetchText(q: CiteQuery): Promise<string> {
    const { url, host } = upstreamUrl(q);
    let res: Response;
    try {
      res = await doFetch(url, {
        headers: { "User-Agent": USER_AGENT, Accept: q.type === "arxiv" ? "application/atom+xml" : "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      });
    } catch (e) {
      const name = (e as { name?: string })?.name;
      if (name === "TimeoutError" || name === "AbortError") {
        throw new AppError(504, "upstream_timeout", `${host} did not answer within ${Math.round(timeoutMs / 1000)} s. The server may not have outbound internet access.`);
      }
      throw new UpstreamError(`Could not reach ${host} (${(e as Error)?.message ?? "network error"}). The server may not have outbound internet access.`);
    }
    if (res.status === 404) {
      throw new NotFoundError(q.type === "doi" ? `No Crossref record for DOI ${q.id}` : q.type === "arxiv" ? `No arXiv paper with id ${q.id}` : `No Open Library record for ISBN ${q.id}`);
    }
    if (!res.ok) throw new UpstreamError(`${host} answered HTTP ${res.status}`);
    const declared = Number(res.headers.get("content-length"));
    if (declared > MAX_RESPONSE_BYTES) throw new UpstreamError(`${host} sent an unexpectedly large response`);
    let text: string;
    try { text = await res.text(); } catch { throw new UpstreamError(`${host} closed the connection`); }
    if (text.length > MAX_RESPONSE_BYTES) throw new UpstreamError(`${host} sent an unexpectedly large response`);
    return text;
  }

  async function fetchRecord(q: CiteQuery): Promise<CiteRecord> {
    const text = await fetchText(q);
    if (q.type === "arxiv") return parseArxiv(text, q.id);
    let body: unknown;
    try { body = JSON.parse(text); } catch { throw new UpstreamError(`Unexpected response from ${upstreamUrl(q).host}`); }
    return q.type === "doi" ? parseCrossref(body) : parseOpenLibrary(body, q.id);
  }

  async function record(q: CiteQuery): Promise<CiteRecord> {
    const cached = await readCache(q);
    if (cached) return cached;
    const k = `${q.type}:${q.id.toLowerCase()}`;
    let p = inflight.get(k);
    if (!p) {
      p = fetchRecord(q).then(async (r) => { await writeCache(q, r); return r; }).finally(() => inflight.delete(k));
      inflight.set(k, p);
    }
    return p;
  }

  return {
    /** Look up `input`; the cite key is made unique against `takenKeys`. */
    async lookup(input: string, takenKeys: Iterable<string> = []): Promise<CiteLookupResult> {
      return toResult(await record(classify(input)), takenKeys);
    },
  };
}

/** Keys already defined in the project's .bib files (for cite-key de-duplication). */
async function projectKeys(store: ProjectStore, projectId: string): Promise<string[]> {
  if (!(await store.getProject(projectId))) throw new NotFoundError("Project not found");
  const { files } = await store.readAll(projectId);
  return Object.entries(files).filter(([p]) => p.toLowerCase().endsWith(".bib")).flatMap(([, t]) => bibKeys(t));
}

/**
 * GET /api/cite/lookup?q=<doi | doi.org URL | arXiv id/URL | ISBN>[&project=<id>][&keys=a,b]  ->  CiteLookupResult
 * `project` / `keys`: existing cite keys to avoid (suffix b, c, ... is appended on collision).
 */
export const mount: Mount = (app, ctx) => {
  const service = createCiteService({ cacheDir: join(ctx.config.dataDir, "cite-cache") });
  app.get("/api/cite/lookup", async (c) => {
    const q = c.req.query("q") ?? "";
    const taken = (c.req.query("keys") ?? "").split(",").map((k) => k.trim()).filter(Boolean);
    const project = c.req.query("project");
    if (project) {
      authOf(ctx).require(c.get("principal"), "project:read", project); // the project's .bib keys are project data
      taken.push(...(await projectKeys(ctx.store, project)));
    }
    return c.json(await service.lookup(q, taken), 200, { "cache-control": "private, max-age=300" });
  });
};
