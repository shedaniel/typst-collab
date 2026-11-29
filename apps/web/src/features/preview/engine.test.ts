// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { getFiles } from "@typst-collab/shared";
import type { FromWorker, ToWorker } from "./protocol";

vi.mock("~/features/fonts/fontPack", () => ({
  getFontPack: () => Promise.resolve({ fonts: [], source: "bundled" }),
  neededPackFonts: () => [],
  packKey: () => "pack:x",
}));
vi.mock("./warm", () => ({ createCompileWorker: () => { throw new Error("tests inject workers"); }, takeWarmWorker: () => null }));

const { PreviewEngine } = await import("./engine");
const { usePreview } = await import("./store");

/** Stands in for compile.worker.ts: answers like it, and can be told to fail the way a poisoned wasm instance does. */
class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  received: ToWorker[] = [];
  terminated = false;
  failCompiles = false;
  constructor() { FakeWorker.all.push(this); setTimeout(() => this.send({ t: "ready" }), 0); }
  send(m: FromWorker) { if (!this.terminated) this.onmessage?.({ data: m } as MessageEvent<FromWorker>); }
  postMessage(m: ToWorker) {
    if (this.terminated) return;
    this.received.push(m);
    if (m.t !== "compile") return;
    setTimeout(() => this.failCompiles
      ? this.send({ t: "crash", id: m.id, message: "recursive use of an object detected which would lead to unsafe aliasing in rust", fatal: true, trace: ["> compile", "! compile: unreachable"] })
      : this.send({ t: "compiled", id: m.id, ok: true, data: new Uint8Array([1, 2, 3]), action: "reset", diagnostics: [], ms: 1, missing: [] }), 5);
  }
  terminate() { this.terminated = true; }
}

const until = async (cond: () => boolean, ms = 6000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error("timeout"); await new Promise((r) => setTimeout(r, 20)); }
};

function fakeSession() {
  const doc = new Y.Doc();
  getFiles(doc).set("main.typ", new Y.Text("= Hello"));
  getFiles(doc).set("ch.typ", new Y.Text("Chapter"));
  return { doc, provider: { on() {}, off() {} }, isSynced: true, connection: "connected" } as never;
}

afterEach(() => { FakeWorker.all = []; });

describe("PreviewEngine crash recovery", () => {
  test("a poisoned worker is replaced, everything is re-sent, and the preview recompiles", async () => {
    const session = fakeSession();
    const engine = new PreviewEngine(session, "p1", () => new FakeWorker() as unknown as Worker);
    const artifacts: string[] = [];
    engine.onArtifact((_d, action) => artifacts.push(action));
    await until(() => artifacts.length === 1);
    const first = FakeWorker.all[0]!;
    first.failCompiles = true;
    getFiles((session as { doc: Y.Doc }).doc).get("main.typ")!.insert(0, "x");
    await until(() => first.terminated);
    expect(usePreview.getState().phase).toBe("booting");
    expect(usePreview.getState().bootReason).toBe("recover");
    await until(() => artifacts.length === 2);
    const second = FakeWorker.all[1]!;
    const sync = second.received.find((m) => m.t === "sync") as Extract<ToWorker, { t: "sync" }>;
    expect(Object.keys(sync.text).sort()).toEqual(["ch.typ", "main.typ"]); // full resync, not a diff
    expect(sync.text["main.typ"]).toBe("x= Hello");
    expect(usePreview.getState().phase).toBe("idle");
    engine.destroy();
  });

  test("repeated crashes stop after the budget; Retry starts over", async () => {
    const session = fakeSession();
    const engine = new PreviewEngine(session, "p2", () => { const w = new FakeWorker(); w.failCompiles = FakeWorker.all.length <= 4; return w as unknown as Worker; });
    await until(() => usePreview.getState().phase === "crashed", 8000);
    expect(FakeWorker.all.length).toBe(4); // the first + 3 automatic restarts
    expect(FakeWorker.all.every((w) => w.terminated)).toBe(true);
    engine.restart();
    await until(() => usePreview.getState().phase === "idle");
    expect(FakeWorker.all.length).toBe(5);
    engine.destroy();
  }, 12_000);
});
