import { describe, expect, it } from "vitest";
import { LruStore } from "./lruStore";

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), raw: m }; };

describe("LruStore", () => {
  it("saves, restores and keeps projects apart", () => {
    const s = new LruStore<number>({ max: 10 });
    s.set("p1", "a.typ", 1); s.set("p2", "a.typ", 2);
    expect(s.get("p1", "a.typ")).toBe(1);
    expect(s.get("p2", "a.typ")).toBe(2);
    expect(s.get("p1", "b.typ")).toBeUndefined();
  });
  it("evicts the least recently used entry", () => {
    const s = new LruStore<number>({ max: 3 });
    s.set("p", "a", 1); s.set("p", "b", 2); s.set("p", "c", 3);
    s.get("p", "a"); // a is fresh again
    s.set("p", "d", 4);
    expect(s.peek("p", "b")).toBeUndefined();
    expect([s.peek("p", "a"), s.peek("p", "c"), s.peek("p", "d")]).toEqual([1, 3, 4]);
  });
  it("renames a file, and a folder with everything under it, without touching other tabs", () => {
    const s = new LruStore<number>({ max: 10 });
    s.set("p", "ch/a.typ", 1); s.set("p", "ch/sub/b.typ", 2); s.set("p", "other.typ", 3); s.set("q", "ch/a.typ", 9);
    s.rename("p", "ch/a.typ", "ch/z.typ");
    expect(s.peek("p", "ch/z.typ")).toBe(1);
    expect(s.peek("p", "ch/a.typ")).toBeUndefined();
    s.rename("p", "ch", "chapters");
    expect(s.peek("p", "chapters/z.typ")).toBe(1);
    expect(s.peek("p", "chapters/sub/b.typ")).toBe(2);
    expect(s.peek("p", "other.typ")).toBe(3);
    expect(s.peek("q", "ch/a.typ")).toBe(9);
  });
  it("deletes files and folders, and prunes what no longer exists", () => {
    const s = new LruStore<number>({ max: 10 });
    s.set("p", "ch/a.typ", 1); s.set("p", "ch/b.typ", 2); s.set("p", "keep.typ", 3); s.set("p", "gone.typ", 4);
    s.removeUnder("p", "ch");
    expect(s.entries("p").map(([k]) => k).sort()).toEqual(["gone.typ", "keep.typ"]);
    s.prune("p", (path) => path === "keep.typ");
    expect(s.entries("p").map(([k]) => k)).toEqual(["keep.typ"]);
    s.removeUnder("p", "chapter"); // a folder prefix is not a string prefix
    expect(s.peek("p", "keep.typ")).toBe(3);
  });
  it("persists to storage and reloads (a reload within the session)", () => {
    const storage = mem();
    const a = new LruStore<{ x: number }>({ max: 5, storage, storageKey: "k" });
    a.set("p", "f", { x: 7 }); a.flush();
    const b = new LruStore<{ x: number }>({ max: 5, storage, storageKey: "k" });
    expect(b.get("p", "f")).toEqual({ x: 7 });
  });
  it("starts empty from corrupt storage", () => {
    const storage = mem(); storage.setItem("k", "{not json");
    expect(new LruStore<number>({ max: 5, storage, storageKey: "k" }).size).toBe(0);
  });
});
