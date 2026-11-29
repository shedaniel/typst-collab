import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { getFiles } from "@typst-collab/shared";
import { diffAssets, diffFiles, hunks } from "./model";
import { anchorHunks, revertHunks } from "./revert";

const meta = (hash: string) => ({ hash, size: 1, mime: "image/png", updatedAt: 0 });

describe("hunks", () => {
  it("reports exact offsets on both sides", () => {
    const base = "a\nb\nc\nd\n", cur = "a\nB\nc\nd\ne\n";
    const hs = hunks(base, cur);
    expect(hs).toHaveLength(2);
    expect(hs[0]).toMatchObject({ fromA: 2, toA: 4, fromB: 2, toB: 4, baseText: "b\n", curText: "B\n" });
    expect(hs[1]).toMatchObject({ fromA: 8, toA: 8, fromB: 8, toB: 10, baseText: "", curText: "e\n" });
    for (const h of hs) { expect(base.slice(h.fromA, h.toA)).toBe(h.baseText); expect(cur.slice(h.fromB, h.toB)).toBe(h.curText); }
  });
  it("marks only new characters as fresh", () => {
    const [h] = hunks("The quick fox\n", "The slow fox\n");
    expect(h!.fresh.map(([s, e]) => h!.curText.slice(s, e)).join("")).toBe("slow");
  });
});

describe("project diff", () => {
  it("counts lines per file", () => {
    expect(diffFiles({ "a.typ": "1\n2\n", "gone.typ": "x\n" }, { "a.typ": "1\n3\n", "new.typ": "n\nm" })).toEqual([
      { path: "a.typ", status: "modified", added: 1, removed: 1 },
      { path: "gone.typ", status: "removed", added: 0, removed: 1 },
      { path: "new.typ", status: "added", added: 2, removed: 0 },
    ]);
  });
  it("detects asset renames by hash", () => {
    expect(diffAssets({ "a.png": meta("h1"), "b.png": meta("h2"), "c.png": meta("h3") }, { "img/a.png": meta("h1"), "b.png": meta("h9"), "d.png": meta("h4") })).toEqual([
      { path: "b.png", status: "changed" },
      { path: "c.png", status: "removed" },
      { path: "d.png", status: "added" },
      { path: "img/a.png", status: "renamed", from: "a.png" },
    ]);
  });
});

describe("hunk revert", () => {
  const BASE = "intro\nThe quick fox\nmiddle\nend\n";
  const AGENT = "intro\nThe slow fox\nmiddle\nend\nagent line\n";
  const setup = () => {
    const doc = new Y.Doc();
    getFiles(doc).set("main.typ", new Y.Text(AGENT));
    const t = getFiles(doc).get("main.typ")!;
    return { doc, t, hs: anchorHunks(t, hunks(BASE, AGENT)) };
  };
  const nobody = () => [] as string[];

  it("restores the baseline for every hunk, even after unrelated edits", () => {
    const { doc, t, hs } = setup();
    t.insert(0, "human title\n"); // a later human edit elsewhere
    const res = revertHunks(doc, "main.typ", hs, nobody);
    expect(res).toMatchObject({ applied: 2, skipped: [] });
    expect(t.toString()).toBe(`human title\n${BASE}`);
  });

  it("skips hunks whose text changed since (and reports them)", () => {
    const { doc, t, hs } = setup();
    t.insert(AGENT.indexOf("slow") + 4, "ish"); // human touched the agent's text
    const res = revertHunks(doc, "main.typ", hs, nobody);
    expect(res.applied).toBe(1);
    expect(res.skipped.map((s) => s.check.reason)).toEqual(["changed"]);
    expect(t.toString()).toBe("intro\nThe slowish fox\nmiddle\nend\n");
  });

  it("skips hunks whose new text was typed by a person unless forced", () => {
    const { doc, t, hs } = setup();
    const slow = AGENT.indexOf("slow");
    const humans = (from: number, to: number) => (from < slow + 4 && to > slow ? ["Swift Otter"] : []);
    const res = revertHunks(doc, "main.typ", hs, humans);
    expect(res.applied).toBe(1);
    expect(res.skipped[0]!.check).toEqual({ ok: false, reason: "human", by: ["Swift Otter"] });
    expect(revertHunks(doc, "main.typ", res.skipped.map((s) => s.hunk), humans, true).applied).toBe(1);
    expect(t.toString()).toBe(BASE);
  });

  it("is one transaction with the review-revert origin (undoable)", () => {
    const { doc, t, hs } = setup();
    const um = new Y.UndoManager(getFiles(doc), { trackedOrigins: new Set(["review-revert"]) });
    revertHunks(doc, "main.typ", hs, nobody);
    expect(um.undoStack).toHaveLength(1);
    um.undo();
    expect(t.toString()).toBe(AGENT);
  });
});
