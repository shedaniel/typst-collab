import { log } from "../core/log";

/** A point on a rendered page: 1-based page, coordinates in pt from the page's top-left corner. */
export interface DocPoint { page: number; x: number; y: number }
/** A source location as tinymist reports it (server URI, 0-based line/character). */
export interface SourcePoint { uri: string; line: number; character: number; endLine: number; endCharacter: number }

export interface JumpHost {
  /** `workspace/executeCommand` on tinymist; resolves with the result (null on error/timeout). */
  exec(command: string, args: unknown[]): Promise<unknown>;
  /** Absolute path of the pinned main file, or null before it is known. */
  mainPath(): string | null;
}

const TASK_ID = "typst-collab-jump";
const START_TIMEOUT_MS = 8000;
const ANSWER_TIMEOUT_MS = 900;
/** The first answer of a freshly started preview task waits for its initial compile (cold start right after opening a project). */
const FIRST_ANSWER_TIMEOUT_MS = 2500;

/** Parses a data-plane `jump` payload: `"1 20 65.8, 2 20 30"` -> points. */
export function parseJump(payload: string): DocPoint[] {
  const out: DocPoint[] = [];
  for (const part of payload.split(",")) {
    const [p, x, y] = part.trim().split(/\s+/).map(Number);
    if (Number.isInteger(p) && p! >= 1 && Number.isFinite(x) && Number.isFinite(y)) out.push({ page: p!, x: x!, y: y! });
  }
  return out;
}

/**
 * Typst's own `jump_from_click` / `jump_from_cursor`, reached through a headless tinymist preview task: tinymist lays
 * the document out exactly like the browser compiler (same Typst version, same sources from didChange), so its
 * answers are exact. Click -> source comes back as `window/showDocument`; cursor -> document as a `jump` message on
 * the preview's data-plane WebSocket. The preview task is started on first use and kept for the connection.
 */
export class PreviewJumps {
  private started: Promise<WebSocket | null> | null = null;
  private socket: WebSocket | null = null;
  /** The current preview task has answered a jump request (it has compiled at least once). */
  private answered = false;
  private queue: Promise<unknown> = Promise.resolve();
  private onShow: ((p: SourcePoint) => void) | null = null;
  private onJump: ((p: DocPoint[]) => void) | null = null;
  private disposed = false;
  /** Latest-wins per kind: a request still waiting in the queue when a newer one of its kind arrives is answered empty. */
  private latest = { click: 0, cursor: 0 };

  constructor(private readonly host: JumpHost) {}

  /** Source location of a point on a page (null if nothing there, e.g. whitespace). */
  fromClick(at: DocPoint): Promise<SourcePoint | null> {
    const gen = ++this.latest.click;
    return this.serial(async () => {
      if (gen !== this.latest.click) return null;
      const ws = await this.ensure();
      if (!ws) return null;
      const answer = new Promise<SourcePoint | null>((resolve) => {
        const t = setTimeout(() => (this.onShow = null, resolve(null)), ANSWER_TIMEOUT_MS);
        this.onShow = (p) => (clearTimeout(t), this.onShow = null, resolve(p));
      });
      ws.send(`src-point ${JSON.stringify({ page_no: at.page, x: at.x, y: at.y })}`);
      return answer;
    });
  }

  /** Rendered positions of a source position (absolute path, 0-based line/character); empty if it renders nowhere. */
  fromCursor(path: string, line: number, character: number): Promise<DocPoint[]> {
    const gen = ++this.latest.cursor;
    return this.serial(async () => {
      if (gen !== this.latest.cursor) return [];
      if (!(await this.ensure())) return [];
      const timeout = this.answered ? ANSWER_TIMEOUT_MS : FIRST_ANSWER_TIMEOUT_MS;
      const answer = new Promise<DocPoint[]>((resolve) => {
        const t = setTimeout(() => (this.onJump = null, resolve([])), timeout);
        this.onJump = (p) => (clearTimeout(t), this.onJump = null, this.answered = true, resolve(p));
      });
      await this.host.exec("tinymist.scrollPreview", [TASK_ID, { event: "panelScrollTo", filepath: path, line, character }]);
      return answer;
    });
  }

  /** tinymist's `window/showDocument` request; true if it answered one of our clicks (then it must not reach the browser). */
  showDocument(params: { uri?: string; selection?: { start: { line: number; character: number }; end: { line: number; character: number } } }): boolean {
    if (!this.started) return false;
    const sel = params.selection;
    if (this.onShow && params.uri && sel) this.onShow({ uri: params.uri, line: sel.start.line, character: sel.start.character, endLine: sel.end.line, endCharacter: sel.end.character });
    return true;
  }

  /** The main file changed: the next request starts a fresh preview task for it. */
  async reset(): Promise<void> {
    if (!this.started) return;
    const was = this.started;
    this.started = null;
    this.closeSocket();
    if (await was) await this.host.exec("tinymist.doKillPreview", [TASK_ID]);
  }

  dispose(): void {
    this.disposed = true;
    this.closeSocket();
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private closeSocket() {
    try { this.socket?.close(); } catch { /* already closed */ }
    this.socket = null;
    this.answered = false;
  }

  private ensure(): Promise<WebSocket | null> {
    return (this.started ??= this.start().catch((e) => {
      log.warn("lsp: preview jumps unavailable", { error: e as Error });
      return null;
    }));
  }

  private async start(): Promise<WebSocket | null> {
    const main = this.host.mainPath();
    if (!main || this.disposed) return null;
    const res = (await this.host.exec("tinymist.doStartPreview", [[
      "--task-id", TASK_ID, "--data-plane-host=127.0.0.1:0", "--no-open", "--invert-colors=never", main,
    ]])) as { dataPlanePort?: number } | null;
    const port = res?.dataPlanePort;
    if (!port || this.disposed) return null;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
    ws.binaryType = "arraybuffer";
    const dec = new TextDecoder();
    ws.onmessage = (e) => {
      if (!(e.data instanceof ArrayBuffer)) return;
      const bytes = new Uint8Array(e.data);
      const comma = bytes.indexOf(44);
      if (comma !== 4 || dec.decode(bytes.subarray(0, 4)) !== "jump") return; // render diffs etc. are not ours to use
      this.onJump?.(parseJump(dec.decode(bytes.subarray(5))));
    };
    ws.onclose = () => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.answered = false;
      this.started = null; // restart on the next request
    };
    const opened = await new Promise<boolean>((resolve) => {
      const t = setTimeout(() => resolve(false), START_TIMEOUT_MS);
      ws.onopen = () => (clearTimeout(t), resolve(true));
      ws.onerror = () => (clearTimeout(t), resolve(false));
    });
    if (!opened || this.disposed) { ws.close(); return null; }
    this.socket = ws;
    return ws;
  }
}
