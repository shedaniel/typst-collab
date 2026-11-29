import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { makeEditorPos, resolveEditorPos } from "./viewPositions";

function docWith(text: string) { const doc = new Y.Doc(); const t = doc.getText("t"); t.insert(0, text); return { doc, t }; }

describe("editor positions mapped through edits", () => {
  const text = "line one\nline two\nline three\nline four\n";
  it("returns the same offsets when nothing changed", () => {
    const { t } = docWith(text);
    const pos = makeEditorPos(t, { topIndex: 18, dy: 5, anchor: 20, head: 24 });
    expect(resolveEditorPos(pos, t)).toEqual({ topIndex: 18, dy: 5, anchor: 20, head: 24 });
  });
  it("follows the text when others insert above it", () => {
    const { t } = docWith(text);
    const pos = makeEditorPos(t, { topIndex: 18, dy: 0, anchor: 18, head: 18 }); // start of "line three"
    t.insert(0, "REMOTE INSERT\n");
    const r = resolveEditorPos(pos, t);
    expect(t.toString().slice(r.topIndex, r.topIndex + 10)).toBe("line three");
    expect(r.anchor).toBe(r.topIndex);
  });
  it("clamps when the text got shorter, and falls back to the number for a malformed position", () => {
    const { t } = docWith(text);
    const pos = makeEditorPos(t, { topIndex: 30, dy: 0, anchor: 35, head: 38 });
    t.delete(10, t.length - 10);
    const r = resolveEditorPos(pos, t);
    expect(r.topIndex).toBeLessThanOrEqual(t.length);
    expect(r.head).toBeLessThanOrEqual(t.length);
    const bad = { ...pos, top: { nope: true } as never, relAnchor: null, relHead: null, topIndex: 5, anchor: 999 };
    expect(resolveEditorPos(bad, t)).toMatchObject({ topIndex: 5, anchor: t.length });
  });
  it("survives a JSON round trip (sessionStorage)", () => {
    const { t } = docWith(text);
    const pos = JSON.parse(JSON.stringify(makeEditorPos(t, { topIndex: 9, dy: 3, anchor: 9, head: 12 })));
    expect(resolveEditorPos(pos, t)).toEqual({ topIndex: 9, dy: 3, anchor: 9, head: 12 });
  });
});
