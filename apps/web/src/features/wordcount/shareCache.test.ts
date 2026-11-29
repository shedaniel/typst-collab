import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DEFAULT_COUNT_OPTIONS } from "./count";
import { ShareCache } from "./shareCache";

const text = (s: string) => { const d = new Y.Doc(); const t = d.getText("t"); t.insert(0, s); return t; };

describe("ShareCache", () => {
  it("computes a file once, serves it from the cache, and recomputes only the invalidated file", () => {
    const c = new ShareCache();
    const a = text("one two three"), b = text("four five");
    const first = c.ensure("a.typ", a, DEFAULT_COUNT_OPTIONS);
    c.ensure("b.typ", b, DEFAULT_COUNT_OPTIONS);
    expect(c.computed).toBe(2);
    expect(c.ensure("a.typ", a, DEFAULT_COUNT_OPTIONS)).toBe(first); // a reopen with nothing dirty is instant
    expect(c.computed).toBe(2);
    a.insert(a.length, " more words here");
    c.invalidate("a.typ");
    const second = c.ensure("a.typ", a, DEFAULT_COUNT_OPTIONS);
    expect(c.computed).toBe(3); // b untouched
    expect(Object.values(second).reduce((x, y) => x + y, 0)).toBe(6);
  });
  it("forgets deleted files and clears on option changes", () => {
    const c = new ShareCache();
    c.ensure("a.typ", text("x y"), DEFAULT_COUNT_OPTIONS);
    c.ensure("gone.typ", text("x"), DEFAULT_COUNT_OPTIONS);
    c.forget((p) => p === "a.typ");
    expect(c.has("gone.typ")).toBe(false);
    c.clear();
    expect(c.has("a.typ")).toBe(false);
  });
});
