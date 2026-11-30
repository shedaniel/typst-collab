import { handleRetry } from "~/features/auth/limitNotices";
import { getAssets, getFiles, getMainFile, getMeta, isFontPath, isTextPath } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { useProblems } from "~/features/problems/store";
import type { AssetRef, FromWorker, ToWorker } from "./protocol";
import type { DocRegions, RawPageGeometry } from "./overlays/geometry";

export interface ProbeResult { pages: RawPageGeometry[] | null; regions: DocRegions | null }
export interface SnippetResult { data: Uint8Array | null; error: string | null }
import { usePreview } from "./store";
import { ApiError, reportAuthFailure } from "~/lib/api";
import { STEP_ORDER } from "./bootProgress";
import { bootDispatch, bootLog, handleBootMessage, useBoot } from "./bootStore";
import { createCompileWorker, takeWarmWorker } from "./warm";
import { getFontPack, type FontPackResult, type PackFont } from "~/features/fonts/fontPack";
import { assetRef, fontSet } from "./sources";
import { useMissingAssets } from "~/features/assets/missing";
import { RecoveryPolicy } from "./recovery";

/** Diagnostics that mean the environment failed (a download, a file read), not the document. */
const ENVIRONMENT_FAILURE = /failed to load file|access denied|network error|failed to fetch|engine (stopped|is not)|not ready|download (failed|interrupted)|ERR_[A-Z_]+/i;

const DEBOUNCE_MS = 120;
const MAX_WAIT_MS = 450;

type ArtifactListener = (data: Uint8Array, action: "reset" | "merge") => void;

/**
 * Keeps the compile worker in step with the Y.Doc: changes (local or remote) are debounced, diffed against what the
 * worker already has, and compiled one at a time (latest wins).
 */
export class PreviewEngine {
  private worker: Worker;
  private timer = 0;
  private nextId = 1;
  private inFlight = false;
  private dirty = true;
  private pendingSince = 0;
  private ready = false;
  private sentText = new Map<string, string>();
  private sentAssets = new Map<string, string>();
  private listener: ArtifactListener | null = null;
  private pack: PackFont[] | null = null;
  private warmedFonts = false;
  /** The project socket did not sync in time but the document is loaded: compile what we have. */
  private offline = false;
  private offlineTimer = 0;
  private unobserve: () => void;
  private probes = new Map<number, (r: ProbeResult | null) => void>();
  /** bumps with every new artifact; the probe result is cached per artifact */
  private artifactSeq = 0;
  private probeCache: { seq: number; result: Promise<ProbeResult | null> } | null = null;
  private snippets = new Map<number, (r: SnippetResult) => void>();

  private recovery = new RecoveryPolicy(3, 60_000, 400);
  private recoverTimer = 0;
  private autoRetries = 0;
  private autoRetryTimer = 0;
  /** between a crash and the first compile of the replacement worker */
  private recovering = false;
  private destroyed = false;

  /** The engine of the workspace on screen (snippet previews from dialogs and palettes go through it). */
  static current: PreviewEngine | null = null;

  constructor(private session: CollabSession, private projectId: string, private spawnWorker: () => Worker = createCompileWorker) {
    PreviewEngine.current = this;
    const adopted = takeWarmWorker();
    this.worker = adopted ?? spawnWorker();
    this.ready = !!adopted; // a warmed worker has long since said "ready"
    const steps = useBoot.getState().state.steps;
    const keep = adopted ? (["compiler", "fonts"] as const).filter((id) => steps[id].status === "active" || steps[id].status === "done") : [];
    const now = Date.now();
    bootDispatch({ t: "reset", at: now, keep: [...keep] });
    bootLog.page(`preview engine for ${projectId} (${adopted ? "adopted the warm worker" : "new worker"})`);
    this.attach(this.worker);
    usePreview.getState().set({ phase: "booting", hasDocument: false, ok: true, pages: 0, ms: null, message: null });

    const doc = session.doc;
    const files = getFiles(doc), assets = getAssets(doc), meta = getMeta(doc);
    const poke = () => this.schedule();
    files.observeDeep(poke);
    assets.observe(poke);
    meta.observe(poke);

    // step 1: the project socket
    if (steps.fonts.status === "waiting" || !keep.includes("fonts")) bootDispatch({ t: "start", step: "fonts", at: now, note: "looking up the font list" });
    const wsNote = () => `websocket ${session.connection}`;
    if (session.isSynced) { bootDispatch({ t: "start", step: "connect", at: now }); bootDispatch({ t: "done", step: "connect", at: now }); }
    else bootDispatch({ t: "start", step: "connect", at: now, note: wsNote() });
    const onStatus = () => { if (!session.isSynced) bootDispatch({ t: "note", step: "connect", note: wsNote() }); };
    const onSync = (synced: boolean) => {
      if (!synced) return;
      window.clearTimeout(this.offlineTimer);
      this.setOffline(false);
      bootDispatch({ t: "done", step: "connect", at: Date.now(), note: `synced ${((Date.now() - now) / 1000).toFixed(1)} s after opening` });
      this.schedule();
    };
    session.provider.on("status", onStatus);
    session.provider.on("sync", onSync);
    // after 10 s without a sync, compile from the document as loaded (if there is one), and say so
    this.offlineTimer = window.setTimeout(() => {
      if (session.isSynced) return;
      if (files.size > 0) { this.setOffline(true); this.schedule(0); }
      else bootLog.page("socket not synced after 10 s and no local document yet: still waiting");
    }, 10_000);
    this.unobserve = () => { files.unobserveDeep(poke); assets.unobserve(poke); meta.unobserve(poke); session.provider.off("status", onStatus); session.provider.off("sync", onSync); window.clearTimeout(this.offlineTimer); };

    // step 3: the font list never blocks: it answers, or the bundled fonts stand in after a few seconds
    void getFontPack().then((p) => this.onPack(p));
    this.worker.postMessage({ t: "warm", fonts: [] } satisfies ToWorker); // the compiler download starts now, not after the font list
    if (session.isSynced) this.schedule();
  }

  private attach(worker: Worker) {
    worker.onmessage = (e: MessageEvent<FromWorker>) => { if (worker === this.worker) this.onMessage(e.data); };
    worker.onerror = (e) => {
      if (worker !== this.worker) return;
      const reason = e.message || "The preview worker failed to start.";
      if (!usePreview.getState().hasDocument && useBoot.getState().state.steps.compiler.status !== "done") {
        // the very first start failed (wasm compile): the boot panel explains it, and the engine tries again on its own (see `recover`)
        bootDispatch({ t: "fail", step: "compiler", at: Date.now(), error: { reason } });
      }
      this.recover(`worker error: ${reason}`);
    };
  }

  /**
   * Replace a broken compiler: a new worker (= a fresh wasm instance; a trapped one must never be reused), all
   * sources and assets re-sent, recompiled. The last good render stays on screen meanwhile. Automatic attempts back
   * off exponentially and stop after a few within a minute; then the preview shows "Engine stopped" with Retry.
   */
  private recover(reason: string, trace?: string[]) {
    if (this.destroyed) return;
    const delay = this.recovery.next(Date.now());
    console.debug("[preview] engine recovery", { reason, attempt: delay === null ? "exhausted" : `in ${delay} ms` });
    bootLog.page(`engine recovery (${delay === null ? "giving up" : `restart in ${delay} ms`}): ${reason}`);
    for (const line of trace ?? []) bootLog.worker(`trace ${line}`);
    if (trace?.length) console.debug("[preview] last wasm calls before the crash:\n" + trace.join("\n"));
    this.replaceWorker(null);
    if (delay === null) {
      usePreview.getState().set({ phase: "crashed", message: reason });
      console.error("[preview]", reason);
      return;
    }
    this.recovering = true;
    usePreview.getState().set({ phase: "booting", bootReason: "recover" });
    window.clearTimeout(this.recoverTimer);
    this.recoverTimer = window.setTimeout(() => this.replaceWorker(this.spawnWorker()), delay);
  }

  /** Retry after the automatic recovery gave up (or on demand): a fresh worker now, budget reset. */
  restart() {
    this.recovery.reset();
    window.clearTimeout(this.recoverTimer);
    this.recovering = true;
    usePreview.getState().set({ phase: "booting", bootReason: "recover", message: null });
    this.replaceWorker(this.spawnWorker());
  }

  private replaceWorker(next: Worker | null) {
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.terminate();
    for (const r of this.probes.values()) r(null);
    this.probes.clear();
    for (const r of this.snippets.values()) r({ data: null, error: "The preview engine is restarting." });
    this.snippets.clear();
    this.probeCache = null;
    this.sentText.clear();
    this.sentAssets.clear();
    this.inFlight = false;
    this.ready = false;
    this.dirty = true;
    if (!next) { this.worker = { postMessage() {}, terminate() {} } as unknown as Worker; return; } // until the backoff ends
    this.worker = next;
    this.attach(next);
    if (this.pack) this.post({ t: "warm", fonts: fontSet(this.pack, [], []) });
  }

  private setOffline(value: boolean) {
    if (this.offline === value) return;
    this.offline = value;
    bootDispatch({ t: "offline", value });
  }

  private onPack(p: FontPackResult) {
    this.pack = p.fonts;
    if (p.error) bootLog.page(`font list: ${p.error}; using the bundled fonts`);
    if (!this.warmedFonts) {
      this.warmedFonts = true;
      // fetch the default fonts now, while the socket is still syncing
      this.post({ t: "warm", fonts: fontSet(p.fonts, [], []), fontNote: p.error });
    }
    this.schedule(0);
  }

  onArtifact(fn: ArtifactListener) { this.listener = fn; }

  /** Re-run the compile even if nothing changed. */
  refresh() { this.dirty = true; this.sentText.clear(); this.schedule(0); }

  /** Trailing debounce, but never starve the preview: during continuous typing it still refreshes every MAX_WAIT_MS. */
  schedule(delay = DEBOUNCE_MS) {
    const now = performance.now();
    if (!this.dirty || this.pendingSince === 0) this.pendingSince = now;
    this.dirty = true;
    window.clearTimeout(this.timer);
    const wait = Math.max(0, Math.min(delay, this.pendingSince + MAX_WAIT_MS - now));
    this.timer = window.setTimeout(() => this.flush(), wait);
  }

  private flush() {
    if (!this.ready || !this.pack || this.inFlight || !this.dirty || !(this.session.isSynced || this.offline)) return;
    this.dirty = false;
    this.pendingSince = 0;
    const doc = this.session.doc;
    const main = getMainFile(doc);

    const text: Record<string, string> = {};
    const allText: string[] = [];
    const present = new Set<string>();
    getFiles(doc).forEach((yt, path) => {
      present.add(path);
      if (!isTextPath(path) && path !== main) return;
      const s = yt.toString();
      allText.push(s);
      if (this.sentText.get(path) !== s) { text[path] = s; this.sentText.set(path, s); }
    });
    const removeText = [...this.sentText.keys()].filter((p) => !present.has(p));
    removeText.forEach((p) => this.sentText.delete(p));

    const assets: Record<string, AssetRef> = {};
    const projectFonts: AssetRef[] = [];
    const havingAssets = new Set<string>();
    getAssets(doc).forEach((m, path) => {
      havingAssets.add(path);
      const ref = assetRef(this.projectId, path, m);
      if (isFontPath(path)) { projectFonts.push(ref); return; } // fonts are loaded at compiler start, not mapped as files
      const stamp = `${m.hash}:${m.updatedAt ?? 0}`; // re-uploading identical bytes must retry a blob that was missing
      if (this.sentAssets.get(path) !== stamp) { assets[path] = ref; this.sentAssets.set(path, stamp); }
    });
    const removeAssets = [...this.sentAssets.keys()].filter((p) => !havingAssets.has(p));
    removeAssets.forEach((p) => this.sentAssets.delete(p));

    const fonts = fontSet(this.pack, allText, projectFonts);

    const id = this.nextId++;
    this.inFlight = true;
    usePreview.getState().set({ phase: "compiling" });
    this.post({ t: "sync", text, removeText, assets, removeAssets, fonts, paths: [...present, ...havingAssets] });
    this.post({ t: "compile", id, main });
  }

  /** Margins and outline/footnote/bibliography regions of the document as last compiled (cached per artifact). */
  probe(): Promise<ProbeResult | null> {
    if (this.probeCache?.seq === this.artifactSeq) return this.probeCache.result;
    const id = this.nextId++;
    const result = new Promise<ProbeResult | null>((resolve) => this.probes.set(id, resolve));
    this.probeCache = { seq: this.artifactSeq, result };
    this.post({ t: "probe", id, main: getMainFile(this.session.doc) });
    return result;
  }

  /** Compile a small standalone document to a vector artifact (see features/math/snippetPreview.ts). Needs a booted compiler. */
  compileSnippet(source: string): Promise<SnippetResult> {
    if (!this.ready) return Promise.resolve({ data: null, error: "The preview engine is starting." });
    const id = this.nextId++;
    const result = new Promise<SnippetResult>((resolve) => this.snippets.set(id, resolve));
    this.post({ t: "snippet", id, source });
    return result;
  }

  private post(m: ToWorker) { this.worker.postMessage(m); }

  private onMessage(m: FromWorker) {
    const store = usePreview.getState();
    switch (m.t) {
      case "booting": store.set({ phase: "booting", bootReason: this.recovering ? "recover" : m.reason }); break;
      case "boot": case "log": handleBootMessage(m); break;
      case "ratelimit": handleRetry(new ApiError(429, "rate_limited", "Too many requests", { retryAfterSec: m.wait }), m.wait); break;
      case "auth": reportAuthFailure(new ApiError(m.status, m.status === 401 ? "unauthenticated" : "forbidden", "The preview was refused a file")); break;
      case "ready":
        this.ready = true;
        this.schedule(0);
        break;
      case "compiled": {
        this.inFlight = false;
        if (this.recovering) { this.recovering = false; bootLog.page(`engine recovered (${m.ok ? "compiled" : "compiled with errors"})`); console.debug("[preview] engine recovered"); }
        useProblems.getState().setCompile(this.projectId, m.diagnostics);
        useMissingAssets.getState().setCompiled(this.projectId, m.missing);
        bootDispatch({ t: "done", step: "compile", at: Date.now(), note: `${m.ms} ms` });
        if (m.data) { this.artifactSeq++; this.listener?.(m.data, m.action); }
        store.set({ phase: m.ok ? "idle" : "failed", bootReason: null, ok: m.ok, ms: m.ms, message: null, hasDocument: store.hasDocument || !!m.data });
        // a compile that failed because something it needed could not be loaded (a font, a file, the network) is repeated shortly,
        // a couple of times, instead of staying failed until the next edit
        if (m.ok) this.autoRetries = 0;
        else if (this.autoRetries < 2 && m.diagnostics.some((d) => ENVIRONMENT_FAILURE.test(d.message))) {
          this.autoRetries++;
          bootLog.page(`compile failed on a load error: recompiling in 1.5 s (attempt ${this.autoRetries})`);
          window.clearTimeout(this.autoRetryTimer);
          this.autoRetryTimer = window.setTimeout(() => { if (!this.destroyed) this.refresh(); }, 1500);
        }
        if (this.dirty) this.schedule(0);
        break;
      }
      case "probe":
        this.probes.get(m.id)?.({ pages: m.pages, regions: m.regions });
        this.probes.delete(m.id);
        break;
      case "snippet":
        this.snippets.get(m.id)?.({ data: m.data, error: m.error });
        this.snippets.delete(m.id);
        break;
      case "crash":
        if (m.id != null && this.probes.has(m.id)) { this.probes.get(m.id)!(null); this.probes.delete(m.id); if (!m.fatal) break; }
        if (m.id != null && this.snippets.has(m.id)) { this.snippets.get(m.id)!({ data: null, error: m.message }); this.snippets.delete(m.id); if (!m.fatal) break; }
        this.inFlight = false;
        // once the compiler has worked, any crash (a poisoned instance, a failed compile call) is repaired automatically
        if (m.fatal || store.hasDocument || useBoot.getState().state.steps.compiler.status === "done") { this.recover(m.message, m.trace); break; }
        if (!STEP_ORDER.some((id) => useBoot.getState().state.steps[id].status === "failed")) bootDispatch({ t: "fail", step: "compile", at: Date.now(), error: { reason: m.message } });
        console.error("[preview]", m.message);
        // a failed first start (the compiler could not be fetched, a file could not be read) is retried on its own, with the same backoff and
        // budget as any recovery, instead of waiting for the next edit; only when that is used up does the preview stop and show Retry
        this.recover(m.message, m.trace);
        break;
    }
  }

  destroy() {
    this.destroyed = true;
    window.clearTimeout(this.recoverTimer);
    window.clearTimeout(this.timer);
    window.clearTimeout(this.autoRetryTimer);
    this.unobserve();
    this.worker.terminate();
    for (const r of this.probes.values()) r(null);
    for (const r of this.snippets.values()) r({ data: null, error: "The preview engine stopped." });
    if (PreviewEngine.current === this) PreviewEngine.current = null;
    useProblems.getState().setCompile(this.projectId, []);
  }
}
