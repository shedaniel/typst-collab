import { WS_CLOSE } from "@typst-collab/shared";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { AppConfig, ProjectStore, WorkspaceLease } from "../context";
import { killTree } from "../compile/exec";
import { childEnv } from "../compile/child-env";
import { watchMemory } from "../compile/memwatch";
import { log } from "../core/log";
import { FrameDecoder, FrameError, encodeFrame } from "./framing";
import { tinymistSettings } from "./settings";
import { CLIENT_ROOT, UriMapper } from "./uris";
import { messageProblem } from "./confine";
import { PreviewJumps, type DocPoint } from "./jump";

const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
const MAX_BUFFERED_BYTES = 64 * 1024 * 1024;
const EXIT_GRACE_MS = 1500;
const OWN_REQUEST_TIMEOUT_MS = 5000;
const STDERR_TAIL_BYTES = 4096;
const OWN_ID_PREFIX = "typst-collab:";
/** Requests the bridge answers itself (source <-> preview mapping through tinymist's preview task, see jump.ts). */
const JUMP_FROM_CLICK = "typstCollab/jumpFromClick";
const JUMP_FROM_CURSOR = "typstCollab/jumpFromCursor";

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any; result?: unknown; error?: unknown };

/** The WebSocket side of a bridge. */
export interface LspTransport {
  send(text: string): void;
  close(code: number, reason: string): void;
  /** Bytes queued for the client but not yet written to the socket. */
  bufferedAmount(): number;
}

/**
 * One tinymist process per client connection. Text frames carry bare JSON-RPC; this class adds/strips
 * `Content-Length` framing, translates the virtual `file:///project/` root, injects server-side settings and
 * keeps tinymist's entry file pinned to the project's main file.
 */
export class LspBridge {
  private child!: ChildProcessWithoutNullStreams;
  private lease!: WorkspaceLease;
  private mapper!: UriMapper;
  private unsubscribe: (() => void) | null = null;
  private clientSettings: unknown = undefined;
  private settings: Record<string, unknown> = {};
  private pinnedMain: string | null = null;
  /** Resolvers of our own in-flight requests, by id. */
  private ownRequests = new Map<string, (result: unknown) => void>();
  private readonly jumps = new PreviewJumps({
    exec: (command, args) => this.ownRequest("workspace/executeCommand", { command, arguments: args }),
    mainPath: () => (this.pinnedMain ? this.mapper.absolute(this.pinnedMain) : null),
  });
  private onCompileSettled: (() => void) | null = null;
  private initialized = false;
  private released = false;
  private nextOwnId = 1;
  private stderrTail = "";
  private closing = false;
  private exited = false;
  private shutdownTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly decoder = new FrameDecoder(MAX_MESSAGE_BYTES);
  /** Serializes everything coming from the client until the process is up. */
  private chain: Promise<void>;
  private ready: Promise<boolean>;

  constructor(
    private readonly deps: { config: AppConfig; store: ProjectStore },
    private readonly projectId: string,
    private readonly transport: LspTransport,
  ) {
    this.ready = this.start();
    this.chain = this.ready.then(() => undefined);
  }

  /** A text frame from the browser. */
  receive(text: string): void {
    if (this.closing) return;
    if (text.length > MAX_MESSAGE_BYTES) return this.fail(1009, "Message too large");
    this.chain = this.chain.then(() => this.forwardToServer(text)).catch((e) => log.warn("lsp: client message failed", { error: e }));
  }

  private largestSent = 0;
  private unwatchMemory: () => void = () => {};

  /** The browser went away (or the server is shutting down). */
  close(): void {
    this.terminate();
  }

  private async start(): Promise<boolean> {
    const { config, store } = this.deps;
    try {
      this.lease = await store.acquireWorkspace(this.projectId);
      await this.lease.flush();
      const real = await realpath(this.lease.dir);
      this.mapper = new UriMapper(real, [this.lease.dir]);
      const packageDir = join(config.packageCacheDir, "typst");
      await mkdir(packageDir, { recursive: true });

      this.child = spawn(config.tinymistBin, ["lsp"], {
        cwd: real,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: childEnv({ TYPST_PACKAGE_CACHE_PATH: packageDir, TYPST_PACKAGE_PATH: packageDir, NO_COLOR: "1" }),
      });
      this.child.once("error", (e) => {
        log.error("lsp: cannot run tinymist", { bin: config.tinymistBin, error: e });
        this.exited = true;
        this.fail(1011, "Language server is not available");
      });
      this.child.stdout.on("data", (chunk: Buffer) => this.onStdout(chunk));
      this.child.stderr.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        log.debug("tinymist", { project: this.projectId, stderr: text.trimEnd() });
        this.stderrTail = (this.stderrTail + text).slice(-STDERR_TAIL_BYTES);
      });
      this.child.stdin.on("error", () => undefined); // EPIPE after a crash is reported through `close`
      this.child.once("close", (code, signal) => { this.unwatchMemory(); this.onExit(code, signal); });
      this.unwatchMemory = watchMemory(this.child.pid, { limitMb: config.runtime.maxLspMemMb, kind: "lsp", projectId: this.projectId, onExceed: (rss) => { // MAX_LSP_MEM_MB: killed by the watchdog
        log.warn("lsp: tinymist exceeded its memory limit", { project: this.projectId, rssMB: Math.round(rss / 1048576) });
        this.fail(1011, `Language server exceeded the memory limit (${config.runtime.maxLspMemMb} MB)`);
      } });

      this.unsubscribe = await store.subscribe(this.projectId, (e) => {
        if (e.kind === "tree") void this.repinMain().catch(() => undefined);
      });
      return true;
    } catch (e) {
      log.error("lsp: failed to start bridge", { project: this.projectId, error: e as Error });
      this.fail(1011, "Failed to start language server");
      return false;
    }
  }

  // ---- client -> tinymist

  private async forwardToServer(text: string): Promise<void> {
    if (!(await this.ready) || this.closing) return;
    let msg: Message;
    try {
      msg = JSON.parse(text);
    } catch {
      return this.fail(1007, "Invalid JSON");
    }
    if (typeof msg !== "object" || msg === null) return this.fail(1007, "Invalid JSON-RPC message");
    if (this.confined) {
      const problem = messageProblem(msg);
      if (problem) { log.warn("lsp: refused a client message", { project: this.projectId, reason: problem }); return this.fail(1008, "File URI outside the project"); }
    }
    if (this.confined && msg.method === "workspace/executeCommand") {
      // tinymist commands can export to arbitrary paths / start servers; the editor never sends them (the bridge issues its own)
      if (msg.id != null) this.transport.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "executeCommand is not available" } }));
      return;
    }
    if ((msg.method === JUMP_FROM_CLICK || msg.method === JUMP_FROM_CURSOR) && msg.id != null) return void this.answerJump(msg);

    switch (msg.method) {
      case "initialize":
        this.prepareInitialize(msg);
        break;
      case "workspace/didChangeConfiguration":
        this.clientSettings = msg.params?.settings;
        msg.params = { ...msg.params, settings: this.currentSettings() };
        break;
    }
    this.write(text.includes(CLIENT_ROOT) || msg.method === "initialize" ? this.mapper.toServer(msg) : msg);
    if (msg.method === "initialized") {
      this.initialized = true;
      // tinymist can lose edits that arrive while the pinned entry's first compile is in flight, so hold the client
      // back until that compile has reported (compile status notifications are enabled in the settings).
      const settled = this.firstCompileSettled();
      if (await this.repinMain()) await settled;
    }
  }

  /** Not awaited: a slow answer must not hold back the client's other messages. */
  private async answerJump(msg: Message): Promise<void> {
    let result: unknown = null;
    try {
      if (msg.method === JUMP_FROM_CLICK) {
        const p = msg.params as DocPoint;
        if (Number.isInteger(p?.page) && Number.isFinite(p.x) && Number.isFinite(p.y)) {
          const hit = await this.jumps.fromClick({ page: p.page, x: p.x, y: p.y });
          result = hit ? this.mapper.toClient(hit) : null;
        }
      } else {
        const p = msg.params as { uri?: string; line?: number; character?: number };
        const path = typeof p?.uri === "string" ? this.mapper.clientUriToPath(p.uri) : null;
        if (path && Number.isInteger(p.line) && Number.isInteger(p.character)) result = await this.jumps.fromCursor(this.mapper.absolute(path), p.line!, p.character!);
      }
    } catch (e) {
      log.warn("lsp: jump failed", { project: this.projectId, error: e as Error });
    }
    if (!this.closing) this.transport.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  }

  /** accounts mode: the client may only touch its own project directory (viewers get a tinymist process too). */
  private get confined() { return this.deps.config.auth.mode === "accounts"; }

  private currentSettings(): Record<string, unknown> {
    this.settings = tinymistSettings(this.mapper.dir, this.clientSettings, this.deps.config.fontDir, this.confined);
    return this.settings;
  }

  private prepareInitialize(msg: Message): void {
    const params = (msg.params ??= {});
    this.clientSettings = params.initializationOptions;
    params.initializationOptions = this.currentSettings();
    params.processId = null; // the browser's pid means nothing here; lifetime is tied to the socket
    params.rootUri ??= `${CLIENT_ROOT}/`;
    params.workspaceFolders ??= [{ uri: `${CLIENT_ROOT}/`, name: "project" }];
    if (this.confined) { delete params.rootPath; params.rootUri = `${CLIENT_ROOT}/`; params.workspaceFolders = [{ uri: `${CLIENT_ROOT}/`, name: "project" }]; }
  }

  private write(msg: Message): void {
    if (this.exited) return;
    const stdin = this.child.stdin;
    if (stdin.writableLength > MAX_BUFFERED_BYTES) return this.fail(1013, "Language server is overloaded");
    stdin.write(encodeFrame(JSON.stringify({ jsonrpc: "2.0", ...msg })));
  }

  /** Keep tinymist's entry file pinned to the project's main file (also after `set_main_file`). Resolves true once a pin was acknowledged. */
  private async repinMain(): Promise<boolean> {
    if (this.closing || !this.initialized) return false;
    const project = await this.deps.store.getProject(this.projectId).catch(() => null);
    if (!project || project.mainFile === this.pinnedMain) return false;
    const hadMain = this.pinnedMain !== null;
    this.pinnedMain = project.mainFile;
    await this.ownRequest("workspace/executeCommand", { command: "tinymist.pinMain", arguments: [this.mapper.absolute(project.mainFile)] });
    if (hadMain) await this.jumps.reset();
    return true;
  }

  private firstCompileSettled(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, OWN_REQUEST_TIMEOUT_MS);
      this.onCompileSettled = () => (clearTimeout(timer), resolve());
    });
  }

  /** Send a request of our own; resolves with the result (null on error) or after a timeout. */
  private ownRequest(method: string, params: unknown): Promise<unknown> {
    const id = `${OWN_ID_PREFIX}${this.nextOwnId++}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => (this.ownRequests.delete(id), resolve(null)), OWN_REQUEST_TIMEOUT_MS);
      this.ownRequests.set(id, (result) => (clearTimeout(timer), resolve(result)));
      this.write({ id, method, params });
    });
  }

  // ---- tinymist -> client

  private onStdout(chunk: Buffer): void {
    let frames: string[];
    try {
      frames = this.decoder.push(chunk);
    } catch (e) {
      if (e instanceof FrameError) return this.fail(1011, "Language server protocol error");
      throw e;
    }
    for (const frame of frames) this.forwardToClient(frame);
  }

  private forwardToClient(text: string): void {
    let msg: Message;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof msg.id === "string" && msg.id.startsWith(OWN_ID_PREFIX)) {
      if (msg.error) log.warn("lsp: internal request failed", { project: this.projectId, error: msg.error as Record<string, unknown> });
      this.ownRequests.get(msg.id)?.(msg.error ? null : msg.result ?? null);
      this.ownRequests.delete(msg.id);
      return;
    }
    if (msg.method !== undefined && msg.id !== undefined && msg.id !== null && this.answerLocally(msg)) return;
    if (msg.method === "tinymist/documentOutline") return; // emitted by our preview task; the browser has its own outline
    if (msg.method === "tinymist/compileStatus" && msg.params?.status !== "compiling") {
      this.onCompileSettled?.();
      this.onCompileSettled = null;
    }

    const cap = this.deps.config.runtime.wsMaxBufferedMb * 1024 * 1024; // WS_MAX_BUFFERED_MB (+ the biggest message sent: one huge answer is in flight for a healthy client too)
    this.largestSent = Math.max(this.largestSent, text.length);
    if (cap > 0 && this.transport.bufferedAmount() > cap + this.largestSent) return this.fail(WS_CLOSE.slowConsumer, "slow_consumer");
    this.transport.send(this.mapper.mentionsServerPaths(text) ? JSON.stringify(this.mapper.toClient(msg)) : text);
  }

  /** Server->client requests that only make sense between the bridge and tinymist. */
  private answerLocally(msg: Message): boolean {
    switch (msg.method) {
      case "workspace/configuration": {
        const items: unknown[] = msg.params?.items ?? [];
        this.write({ id: msg.id, result: items.map(() => this.settings) });
        return true;
      }
      case "window/showDocument":
        if (!this.jumps.showDocument(msg.params ?? {})) return false;
        this.write({ id: msg.id, result: { success: true } });
        return true;
      case "client/registerCapability":
      case "client/unregisterCapability":
        this.write({ id: msg.id, result: null });
        return true;
      default:
        return false;
    }
  }

  // ---- lifecycle

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    this.exited = true;
    if (this.shutdownTimer) clearTimeout(this.shutdownTimer);
    killTree(this.child.pid);
    if (!this.closing) {
      log.warn("lsp: tinymist exited", { project: this.projectId, code, signal, stderr: this.stderrTail.trim().slice(-1000) });
      this.fail(code === 0 ? 1000 : 1011, code === 0 ? "Language server exited" : `Language server crashed (${signal ?? `exit ${code}`})`);
    }
    this.cleanup();
  }

  /** Close the socket with a reason, then tear everything down. */
  private fail(code: number, reason: string): void {
    if (!this.closing) {
      try {
        this.transport.close(code, reason.slice(0, 120));
      } catch {
        /* socket already closed */
      }
    }
    this.terminate();
  }

  private terminate(): void {
    if (this.closing) return;
    this.closing = true;
    this.unsubscribe?.();
    this.jumps.dispose();
    if (!this.child || this.exited) return this.cleanup();
    // Polite shutdown first; SIGKILL the process group if tinymist does not leave in time.
    try {
      this.write({ id: `${OWN_ID_PREFIX}shutdown`, method: "shutdown" });
      this.write({ method: "exit" });
      this.child.stdin.end();
    } catch {
      /* stdin already closed */
    }
    this.shutdownTimer = setTimeout(() => killTree(this.child.pid), EXIT_GRACE_MS);
  }

  private cleanup(): void {
    this.unsubscribe?.();
    if (this.lease && !this.released) {
      this.released = true;
      this.lease.release();
    }
  }
}

/** Does the message name a file outside the virtual project root (see `confine.ts`)? Kept for callers that only need the verdict. */
export function escapesProject(value: unknown): boolean {
  return messageProblem(value) !== null;
}
