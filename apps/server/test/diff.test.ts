import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { applyDiff, applyOps, diffOps } from "../src/core/diff";

const rnd = (n: number) => Math.floor(Math.random() * n);
const randLines = (n: number) => Array.from({ length: n }, () => `line ${rnd(8)}${"é😀x"[rnd(3)]}\n`).join("");

describe("diff", () => {
  test("identity and simple edits", () => {
    expect(diffOps("abc", "abc")).toEqual([]);
    expect(applyOps("hello world", diffOps("hello world", "hello brave world"))).toBe("hello brave world");
    expect(diffOps("", "x")).toEqual([{ pos: 0, del: 0, ins: "x" }]);
    expect(applyOps("x", diffOps("x", ""))).toBe("");
  });

  test("distant edits stay separate hunks (cursors in between survive)", () => {
    const a = Array.from({ length: 50 }, (_, i) => `row ${i}\n`).join("");
    const b = a.replace("row 2\n", "ROW 2\n").replace("row 45\n", "ROW 45\n");
    const ops = diffOps(a, b);
    expect(ops.length).toBe(2);
    expect(applyOps(a, ops)).toBe(b);
  });

  test("never splits surrogate pairs", () => {
    const a = "x😀y", b = "x😁y";
    const ops = diffOps(a, b);
    expect(applyOps(a, ops)).toBe(b);
    for (const o of ops) expect(a.charCodeAt(o.pos) >= 0xdc00 && a.charCodeAt(o.pos) <= 0xdfff).toBe(false);
  });

  test("fuzz: applying ops always yields target", () => {
    for (let i = 0; i < 400; i++) {
      const a = randLines(rnd(30)), b = rnd(3) === 0 ? randLines(rnd(30)) : a.split("\n").filter(() => rnd(5)).join("\n") + (rnd(2) ? "\nnew" : "");
      expect(applyOps(a, diffOps(a, b))).toBe(b);
    }
  });

  test("applyDiff on Y.Text preserves relative positions", () => {
    const doc = new Y.Doc();
    const t = doc.getText("t");
    t.insert(0, "alpha\nbeta\ngamma\n");
    const pos = Y.createRelativePositionFromTypeIndex(t, 12); // inside "gamma"
    applyDiff(t, "ALPHA\nbeta\ngamma\n");
    const abs = Y.createAbsolutePositionFromRelativePosition(pos, doc)!;
    expect(t.toString()).toBe("ALPHA\nbeta\ngamma\n");
    expect(abs.index).toBe(12);
  });
});
