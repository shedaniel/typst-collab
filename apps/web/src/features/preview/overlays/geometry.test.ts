import { describe, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasTypst, TYPST_BIN } from "~/testing/typstCli";
import { parseProbe, probeSource, resolveMargins, PROBE_LABEL } from "./geometry";

describe("resolveMargins", () => {
  test("auto is 2.5/21 of the shorter side", () => {
    const m = resolveMargins({ p: 1, m: { rest: "auto" }, b: "auto" }, 595.28, 841.89);
    expect(m.left).toBeCloseTo(70.866, 2);
    expect(m.top).toBeCloseTo(70.866, 2);
  });
  test("relative parts resolve against width (x) and height (y)", () => {
    const m = resolveMargins({ p: 1, m: { top: { r: 0.1, a: 0 }, bottom: { r: 0, a: 72 }, left: { r: 0, a: 20 }, right: { r: 0.05, a: 10 } }, b: "auto" }, 400, 600);
    expect(m).toEqual({ top: 60, bottom: 72, left: 20, right: 30 });
  });
  test("inside/outside follow binding and page parity", () => {
    const raw = { m: { inside: { r: 0, a: 80 }, outside: { r: 0, a: 20 }, y: { r: 0, a: 10 } }, b: "left" };
    expect(resolveMargins({ ...raw, p: 1 }, 300, 400)).toMatchObject({ left: 80, right: 20, top: 10 });
    expect(resolveMargins({ ...raw, p: 2 }, 300, 400)).toMatchObject({ left: 20, right: 80 });
    expect(resolveMargins({ ...raw, p: 1, b: "right" }, 300, 400)).toMatchObject({ left: 20, right: 80 });
    expect(resolveMargins({ ...raw, p: 1, b: "auto", lang: "ar" }, 300, 400)).toMatchObject({ left: 20, right: 80 });
  });
  test("parseProbe rejects junk", () => {
    expect(parseProbe(null)).toBeNull();
    expect(parseProbe([{ x: 1 }])).toBeNull();
    expect(parseProbe([{ p: 2, m: {}, b: "auto" }, { p: 1, m: {}, b: "auto" }])!.map((g) => g.p)).toEqual([1, 2]);
  });
});

/** Cross-check against Typst itself: where the body of every page starts must be (left margin, top margin). */
describe.skipIf(!hasTypst)("probe against the Typst CLI", () => {
  test("margins match the real content origin for many #set page forms", () => {
    const pages = [
      `#set page(paper: "a5", margin: (x: 2cm, top: 10%, bottom: 1in))`,
      `#set page(paper: "a4", margin: auto)`,
      `#set page(width: 300pt, height: 500pt, margin: 12%)`,
      `#set page(paper: "us-letter", margin: (inside: 3cm, outside: 1cm, y: 20pt), binding: left)`,
      `#set page(paper: "us-letter", margin: (inside: 3cm, outside: 1cm, y: 20pt), binding: left)`,
      `#set page(paper: "a6", flipped: true, margin: (left: 5mm, rest: 15mm))`,
      `#set page(margin: (left: 10% + 5pt, right: 1cm, top: 2em, bottom: 3cm))`,
    ];
    const body = pages.map((p, i) => `${i ? "#pagebreak()\n" : ""}${p}\n#metadata(${i + 1}) <start>\nText on page ${i + 1}.`).join("\n");
    const dir = mkdtempSync(join(tmpdir(), "probe-"));
    try {
      mkdirSync(join(dir, ".typst-collab"));
      writeFileSync(join(dir, "main.typ"), `#set text(size: 11pt)\n${body}\n`);
      writeFileSync(join(dir, ".typst-collab/probe.typ"), probeSource("main.typ"));
      writeFileSync(join(dir, "pos.typ"), `#include "main.typ"\n#context [#metadata(query(<start>).map(m => (p: m.location().page(), x: m.location().position().x / 1pt, y: m.location().position().y / 1pt))) <pos>]\n`);
      const q = (file: string, sel: string) => JSON.parse(execFileSync(TYPST_BIN, ["query", "--root", dir, join(dir, file), sel, "--field", "value"], { encoding: "utf8" }));
      const geo = parseProbe(q(".typst-collab/probe.typ", `<${PROBE_LABEL}>`))!;
      const sizes = q("pos.typ", "<pos>")[0] as { p: number; x: number; y: number }[];
      const dims = JSON.parse(execFileSync(TYPST_BIN, ["query", "--root", dir, join(dir, "pos.typ"), "<start>", "--field", "value"], { encoding: "utf8" })) as number[];
      expect(dims.length).toBe(pages.length);
      // page sizes from the paper names (pt); the probe does not need them, the renderer reports them
      const paper: [number, number][] = [[419.53, 595.28], [595.28, 841.89], [300, 500], [612, 792], [612, 792], [419.53, 297.64], [419.53, 297.64]]; // set rules carry over: page 7 is still A6 landscape
      for (const s of sizes) {
        const g = geo.find((x) => x.p === s.p)!;
        const [w, h] = paper[s.p - 1]!;
        const m = resolveMargins(g, w, h);
        expect(Math.abs(m.left - s.x)).toBeLessThan(0.05);
        expect(Math.abs(m.top - s.y)).toBeLessThan(0.05);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
