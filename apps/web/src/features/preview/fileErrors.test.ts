import { describe, expect, it } from "vitest";
import type { Diagnostic } from "@typst-collab/shared";
import { explainFileErrors, missingAssetOf, pathReferences, resolveProjectPath } from "./fileErrors";

const denied = "failed to load file (access denied), hints: cannot read file outside of project root, you can adjust the project root with the --root argument";
const err = (message: string, over: Partial<Diagnostic> = {}): Diagnostic => ({ file: "main.typ", line: 1, column: 7, severity: "error", message, ...over });
const ctx = (over: Partial<Parameters<typeof explainFileErrors>[1]> = {}) => ({
  known: new Set(["main.typ", "images/logo.png", "cover.typ"]),
  missing: new Set<string>(),
  sources: new Map([["main.typ", '= Hi\n#image("images/logo.png", width: 3cm)\n#include "nope.typ"\n']]),
  ...over,
});

describe("resolveProjectPath", () => {
  it("resolves relative to the referencing file and from the root", () => {
    expect(resolveProjectPath("a/b.typ", "img/x.png")).toBe("a/img/x.png");
    expect(resolveProjectPath("a/b.typ", "../x.png")).toBe("x.png");
    expect(resolveProjectPath("a/b.typ", "/x.png")).toBe("x.png");
    expect(resolveProjectPath("main.typ", "../x.png")).toBeNull();
  });
});

describe("pathReferences", () => {
  it("finds image/include/read paths with their columns", () => {
    const refs = pathReferences(new Map([["main.typ", '#image("a.png")\n#include "b.typ"\n#let x = "not a path"\n#read("d/e.csv")']]));
    expect(refs.map((r) => [r.path, r.line, r.column])).toEqual([["a.png", 1, 8], ["b.typ", 2, 10], ["d/e.csv", 4, 7]]);
  });
  it("skips package imports", () => {
    expect(pathReferences(new Map([["main.typ", '#import "@preview/cetz:0.3.0": canvas']]))).toEqual([]);
  });
});

describe("explainFileErrors", () => {
  it("names an asset whose blob is missing and attributes it to the referencing line", () => {
    const out = explainFileErrors([err(denied)], ctx({ missing: new Set(["images/logo.png"]) }));
    const a = out.find((d) => missingAssetOf(d.message) === "images/logo.png")!;
    expect(a).toMatchObject({ file: "main.typ", line: 2, column: 8, severity: "error" });
    expect(a.message).toBe('Asset "images/logo.png" is missing from storage. Re-upload it to restore it.');
    expect(out.some((d) => d.message.includes("access denied"))).toBe(false);
  });
  it("turns access-denied for a path that does not exist into 'file not found'", () => {
    const out = explainFileErrors([err(denied)], ctx());
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ line: 3, message: "file not found: nope.typ" });
  });
  it("rewrites typst's own 'file not found (searched at /project/...)' without the virtual root", () => {
    const out = explainFileErrors([err("file not found (searched at /project/imgs/x.png)", { line: 3, column: 8 })], ctx());
    expect(out[0]).toMatchObject({ line: 3, column: 8, message: "file not found: imgs/x.png" });
  });
  it("falls back to the original location when nothing references the missing asset", () => {
    const out = explainFileErrors([err(denied)], ctx({ missing: new Set(["x.png"]), sources: new Map() }));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ file: "main.typ", line: 1, message: expect.stringContaining('"x.png"') });
  });
  it("leaves genuine access errors and other diagnostics alone", () => {
    const ok = { ...ctx(), sources: new Map([["main.typ", '#image("../outside.png")']]), known: new Set(["main.typ"]) };
    expect(explainFileErrors([err(denied)], ok)).toEqual([err(denied)]);
    const other = err("unknown variable: x", { line: 5 });
    expect(explainFileErrors([other], ctx())).toEqual([other]);
  });
  it("does not duplicate when typst reports one error per call", () => {
    const out = explainFileErrors([err(denied), err(denied)], ctx({ missing: new Set(["images/logo.png"]) }));
    expect(out.filter((d) => d.message.startsWith("Asset"))).toHaveLength(1);
  });
});
