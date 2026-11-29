import { getAssets, getFiles, getMainFile, getMeta, isFontPath, isTextPath } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { assetUrl } from "~/lib/api";
import { useProblems } from "~/features/problems/store";
import type { AssetRef, FromWorker, ToWorker } from "./protocol";
import { usePreview } from "./store";
import { getFontPack, neededPackFonts, packKey, type PackFont } from "~/features/fonts/fontPack";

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

  constructor(private session: CollabSession, private projectId: string) {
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
    const fonts: AssetRef[] = [];
    const havingAssets = new Set<string>();
    getAssets(doc).forEach((m, path) => {
      havingAssets.add(path);
      const ref = { url: new URL(assetUrl(this.projectId, path), location.origin).href, hash: m.hash };
      if (isFontPath(path)) { fonts.push(ref); return; } // fonts are loaded at compiler start, not mapped as files
      if (this.sentAssets.get(path) !== m.hash) { assets[path] = ref; this.sentAssets.set(path, m.hash); }
    });
    const removeAssets = [...this.sentAssets.keys()].filter((p) => !havingAssets.has(p));
    removeAssets.forEach((p) => this.sentAssets.delete(p));

    // default pack fonts: small ones always, big ones when the sources need them; then the project's own fonts
    for (const f of neededPackFonts(this.pack, allText)) fonts.unshift({ url: f.url, hash: packKey(f) });

    const id = this.nextId++;
    this.inFlight = true;
    usePreview.getState().set({ phase: "compiling" });
    this.post({ t: "sync", text, removeText, assets, removeAssets, fonts });
    this.post({ t: "compile", id, main });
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
        if (m.data) this.listener?.(m.data, m.action);
        store.set({ phase: m.ok ? "idle" : "failed", bootReason: null, ok: m.ok, ms: m.ms, message: null, hasDocument: store.hasDocument || !!m.data });
        if (this.dirty) this.schedule(0);
        break;
      }
      case "crash":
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
    useProblems.getState().setCompile(this.projectId, []);
  }
}
