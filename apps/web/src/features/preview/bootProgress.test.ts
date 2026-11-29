import { describe, expect, it } from "vitest";
import { bootReduce, diagnosticsText, formatBytes, healthMessage, initialBoot, percentOf, RULES, stepHealth, stepLabel, summarize, type BootEvent, type BootState } from "./bootProgress";

const run = (events: BootEvent[], s: BootState = initialBoot(0)) => events.reduce(bootReduce, s);

describe("reducer", () => {
  it("tracks a download from start to done", () => {
    let s = run([{ t: "start", step: "compiler", at: 100, total: 28_000_000 }]);
    expect(s.steps.compiler).toMatchObject({ status: "active", total: 28_000_000, received: 0 });
    s = run([{ t: "progress", step: "compiler", at: 600, received: 11_200_000 }], s);
    expect(stepLabel(s.steps.compiler)).toBe("Downloading the compiler (10.7 / 26.7 MB)");
    expect(percentOf(s.steps.compiler)).toBeCloseTo(0.4);
    s = run([{ t: "done", step: "compiler", at: 900 }], s);
    expect(s.steps.compiler.status).toBe("done");
    expect(percentOf(s.steps.compiler)).toBe(1);
    expect(stepLabel(s.steps.compiler)).toBe("Compiler ready");
  });
  it("counts files and bytes for fonts", () => {
    const s = run([
      { t: "start", step: "fonts", at: 0, total: 4_100_000, files: { total: 9 } },
      { t: "progress", step: "fonts", at: 10, received: 4_100_000 / 3, files: { done: 3, total: 9, failed: 0 } },
    ]);
    expect(stepLabel(s.steps.fonts)).toBe("Loading fonts (3 / 9 files, 1.3 / 3.9 MB)");
  });
  it("shows bytes received when the total is unknown (compressed, no length)", () => {
    const s = run([{ t: "start", step: "compiler", at: 0 }, { t: "progress", step: "compiler", at: 5, received: 2_500_000 }]);
    expect(stepLabel(s.steps.compiler)).toBe("Downloading the compiler (2.4 MB)");
    expect(percentOf(s.steps.compiler)).toBeNull();
  });
  it("records failures with their cause", () => {
    const s = run([{ t: "start", step: "compiler", at: 0 }, { t: "fail", step: "compiler", at: 50, error: { reason: "HTTP 502", url: "/assets/x.wasm", status: 502, received: 0 } }]);
    expect(s.steps.compiler.status).toBe("failed");
    expect(healthMessage(s.steps.compiler, 60, "failed")).toBe("HTTP 502 (/assets/x.wasm)");
  });
  it("a later start restarts a failed step; a start after done is ignored", () => {
    let s = run([{ t: "start", step: "fonts", at: 0 }, { t: "fail", step: "fonts", at: 5, error: { reason: "x" } }, { t: "start", step: "fonts", at: 9 }]);
    expect(s.steps.fonts).toMatchObject({ status: "active", startedAt: 9, error: null });
    s = run([{ t: "done", step: "fonts", at: 10 }, { t: "start", step: "fonts", at: 11 }], s);
    expect(s.steps.fonts.status).toBe("done");
  });
  it("reset keeps the steps it is told to keep", () => {
    const s = run([{ t: "start", step: "compiler", at: 0 }, { t: "done", step: "compiler", at: 1 }, { t: "start", step: "connect", at: 0 }, { t: "reset", at: 5, keep: ["compiler"] }]);
    expect(s.steps.compiler.status).toBe("done");
    expect(s.steps.connect.status).toBe("waiting");
  });
});

describe("timeout rules", () => {
  const active = (id: "connect" | "compiler", received = 0, progressAt = 0) =>
    run([{ t: "start", step: id, at: 0 }, ...(received ? [{ t: "progress", step: id, at: progressAt, received } as BootEvent] : [])]).steps[id];

  it("websocket: ok, then slow after 4 s, stalled at 10 s", () => {
    const st = active("connect");
    expect(stepHealth(st, 3_000)).toBe("ok");
    expect(stepHealth(st, 4_500)).toBe("slow");
    expect(stepHealth(st, 10_000)).toBe("stalled");
    expect(healthMessage(st, 10_500, "stalled")).toContain("has not synced after 11 s");
  });
  it("downloads: slow after 8 s but only stalled at 30 s while bytes keep arriving", () => {
    let st = active("compiler", 1000, 0);
    for (const t of [5_000, 10_000, 20_000]) { st = bootReduce({ ...initialBoot(0), steps: { ...initialBoot(0).steps, compiler: st } }, { t: "progress", step: "compiler", at: t, received: 1000 + t }).steps.compiler; }
    expect(stepHealth(st, 20_500)).toBe("slow");
    expect(stepHealth(st, 30_500)).toBe("stalled");
    expect(healthMessage(st, 20_500, "slow")).toBe("Still working… slow connection?");
  });
  it("downloads: no data for 12 s is stalled early, with bytes in the message", () => {
    const st = active("compiler", 3_000_000, 1_000);
    expect(stepHealth(st, 11_000)).toBe("slow");
    expect(stepHealth(st, 13_500)).toBe("stalled");
    expect(healthMessage(st, 13_500, "stalled")).toMatch(/No data for 13 s \(2\.9 MB received\)/);
  });
  it("a long first compile blames the right thing", () => {
    const st = run([{ t: "start", step: "compile", at: 0 }]).steps.compile;
    expect(stepHealth(st, 9_000)).toBe("ok");
    expect(stepHealth(st, 31_000)).toBe("stalled");
    expect(healthMessage(st, 31_000, "stalled")).toContain("first compile has taken 31 s");
  });
  it("never reports health for finished or waiting steps", () => {
    const s = initialBoot(0);
    expect(stepHealth(s.steps.fonts, 99_999)).toBe("ok");
    expect(stepHealth(bootReduce(s, { t: "done", step: "fonts", at: 1 }).steps.fonts, 99_999)).toBe("ok");
  });
  it("rules are what the spec says", () => {
    expect(RULES.connect.stalledMs).toBe(10_000);
    expect(RULES.compiler.stalledMs).toBe(30_000);
    expect(RULES.fonts.stalledMs).toBe(30_000);
  });
});

describe("summary and diagnostics", () => {
  it("focuses the failed step, then a stalled one, then the active one", () => {
    let s = run([{ t: "start", step: "connect", at: 0 }, { t: "start", step: "compiler", at: 0, total: 100 }]);
    expect(summarize(s, 1000)).toMatchObject({ health: "ok", chip: "Connecting" });
    expect(summarize(s, 15_000).focus?.id).toBe("connect");
    s = run([{ t: "fail", step: "compiler", at: 2, error: { reason: "HTML instead of wasm" } }], s);
    expect(summarize(s, 3_000)).toMatchObject({ health: "failed", chip: "Preview failed to start" });
  });
  it("the compiler chip shows a percentage", () => {
    const s = run([{ t: "start", step: "compiler", at: 0, total: 1000 }, { t: "progress", step: "compiler", at: 1, received: 400 }]);
    expect(summarize(s, 100).chip).toBe("Compiler 40%");
  });
  it("diagnostics carry step states, errors, socket and logs", () => {
    const s = run([{ t: "start", step: "compiler", at: 0 }, { t: "fail", step: "compiler", at: 90, error: { reason: "HTTP 404", url: "/a.wasm", status: 404, received: 0 } }]);
    const text = diagnosticsText({ state: s, now: 100, userAgent: "UA", crossOriginIsolated: false, socket: { status: "connecting", synced: false, readyState: 0 }, urls: { compiler: "/a.wasm" }, workerLog: Array.from({ length: 30 }, (_, i) => `w${i}`), mainLog: ["m"] });
    expect(text).toContain("crossOriginIsolated: false");
    expect(text).toContain("yjs socket: connecting, synced=false, readyState=0");
    expect(text).toContain("ERROR: HTTP 404 [HTTP 404] /a.wasm (0 bytes received)");
    expect(text).toContain("w29");
    expect(text).not.toContain("w9\n");
  });
  it("formats bytes", () => { expect(formatBytes(512)).toBe("512 B"); expect(formatBytes(1536)).toBe("1.5 kB"); expect(formatBytes(28_325_178)).toBe("27.0 MB"); });
});
