import { getAssets, getFiles, getMainFile, getMeta, isFontPath, isTextPath } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { useProblems } from "~/features/problems/store";
import type { AssetRef, FromWorker, ToWorker } from "./protocol";
import type { DocRegions, RawPageGeometry } from "./overlays/geometry";

export interface ProbeResult { pages: RawPageGeometry[] | null; regions: DocRegions | null }
export interface SnippetResult { data: Uint8Array | null; error: string | null }
import { usePreview } from "./store";
import { getFontPack, type PackFont } from "~/features/fonts/fontPack";
import { assetRef, fontSet } from "./sources";
import { useMissingAssets } from "~/features/assets/missing";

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
  private unobserve: () => void;
  private probes = new Map<number, (r: ProbeResult | null) => void>();
  /** bumps with every new artifact; the probe result is cached per artifact */
  private artifactSeq = 0;
  private probeCache: { seq: number; result: Promise<ProbeResult | null> } | null = null;
  private snippets = new Map<number, (r: SnippetResult) => void>();

  /** The engine of the workspace on screen (snippet previews from dialogs and palettes go through it). */
  static current: PreviewEngine | null = null;

  constructor(private session: CollabSession, private projectId: string) {
    PreviewEngine.current = this;
    this.worker = new Worker(new URL("./compile.worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => this.onMessage(e.data);
    this.worker.onerror = (e) => usePreview.getState().set({ phase: "crashed", message: e.message || "The preview worker failed to start." });
    usePreview.getState().set({ phase: "booting", hasDocument: false, ok: true, pages: 0, ms: null, message: null });

    const doc = session.doc;
    const files = getFiles(doc), assets = getAssets(doc), meta = getMeta(doc);
    const poke = () => this.schedule();
    files.observeDeep(poke);
    assets.observe(poke);
    meta.observe(poke);
    // the first compile needs the doc to be synced from the server
    const onSync = (synced: boolean) => { if (synced) this.schedule(); };
    session.provider.on("sync", onSync);
    this.unobserve = () => { files.unobserveDeep(poke); assets.unobserve(poke); meta.unobserve(poke); session.provider.off("sync", onSync); };
    void getFontPack().then((p) => { this.pack = p.fonts; this.schedule(0); });
    if (session.isSynced) this.schedule();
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
    if (!this.ready || !this.pack || this.inFlight || !this.dirty || !this.session.isSynced) return;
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
      case "booting": store.set({ phase: "booting", bootReason: m.reason }); break;
      case "ready":
        this.ready = true;
        this.schedule(0);
        break;
      case "compiled": {
        this.inFlight = false;
        useProblems.getState().setCompile(this.projectId, m.diagnostics);
        useMissingAssets.getState().setCompiled(this.projectId, m.missing);
        if (m.data) { this.artifactSeq++; this.listener?.(m.data, m.action); }
        store.set({ phase: m.ok ? "idle" : "failed", bootReason: null, ok: m.ok, ms: m.ms, message: null, hasDocument: store.hasDocument || !!m.data });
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
        if (m.id != null && this.probes.has(m.id)) { this.probes.get(m.id)!(null); this.probes.delete(m.id); break; }
        if (m.id != null && this.snippets.has(m.id)) { this.snippets.get(m.id)!({ data: null, error: m.message }); this.snippets.delete(m.id); break; }
        this.inFlight = false;
        store.set({ phase: "crashed", message: m.message });
        console.error("[preview]", m.message);
        break;
    }
  }

  destroy() {
    window.clearTimeout(this.timer);
    this.unobserve();
    this.worker.terminate();
    for (const r of this.probes.values()) r(null);
    for (const r of this.snippets.values()) r({ data: null, error: "The preview engine stopped." });
    if (PreviewEngine.current === this) PreviewEngine.current = null;
    useProblems.getState().setCompile(this.projectId, []);
  }
}
