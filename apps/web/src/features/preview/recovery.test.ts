import { describe, expect, test } from "vitest";
import { isFatalWasmError, RecoveryPolicy, WasmTrace } from "./recovery";

describe("isFatalWasmError", () => {
  test("poisoning failures", () => {
    expect(isFatalWasmError(new Error("recursive use of an object detected which would lead to unsafe aliasing in rust"))).toBe(true);
    expect(isFatalWasmError(new WebAssembly.RuntimeError("unreachable"))).toBe(true);
    expect(isFatalWasmError("RuntimeError: memory access out of bounds")).toBe(true);
  });
  test("ordinary errors are not", () => {
    expect(isFatalWasmError(new Error("document is not compiled, with []"))).toBe(false);
    expect(isFatalWasmError(new Error("unknown variable: x"))).toBe(false);
  });
});

describe("RecoveryPolicy", () => {
  test("exponential backoff, at most 3 in 60 s, then a fresh budget", () => {
    const p = new RecoveryPolicy(3, 60_000, 400);
    expect([p.next(0), p.next(10), p.next(20), p.next(30)]).toEqual([400, 800, 1600, null]);
    expect(p.next(60_001)).toBe(1600); // the first attempt left the window: two remain
    p.reset();
    expect(p.next(60_002)).toBe(400);
  });
});

describe("WasmTrace", () => {
  test("records calls and refuses overlapping ones", async () => {
    const t = new WasmTrace(5);
    let release!: () => void;
    const slow = t.run("compile", () => new Promise<void>((r) => { release = r; }));
    await expect(t.run("map.sync", () => 1)).rejects.toThrow(/overlapping compiler call "map.sync"/);
    release();
    await slow;
    expect(await t.run("probe", () => 2)).toBe(2);
    expect(t.lines().join("\n")).toMatch(/OVERLAP map.sync[\s\S]*< compile[\s\S]*< probe/);
  });
  test("keeps only the last N entries", async () => {
    const t = new WasmTrace(3);
    for (let i = 0; i < 5; i++) await t.run(`op${i}`, () => i);
    expect(t.lines()).toHaveLength(3);
    expect(t.lines().at(-1)).toMatch(/< op4/);
  });
  test("callbacks never throw back into wasm", () => {
    const t = new WasmTrace();
    expect(t.callback("package x", () => { throw new Error("NetworkError"); }, undefined)).toBeUndefined();
    expect(t.lines()[0]).toMatch(/cb package x threw \(swallowed\): NetworkError/);
  });
});
