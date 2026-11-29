import * as Y from "yjs";
import { afterEach, describe, expect, it } from "vitest";
import { getFiles } from "@typst-collab/shared";
import { forgetTyping, typedSince, watchTyping } from "./typedStash";

const setup = () => { const doc = new Y.Doc(); const t = new Y.Text("Hello"); getFiles(doc).set("main.typ", t); const stop = watchTyping(doc); return { doc, t, stop }; };
afterEach(() => forgetTyping());

describe("what this tab typed lately", () => {
  it("collects local insertions per file and not deletions", () => {
    const { doc, t, stop } = setup();
    doc.transact(() => t.insert(5, " world"), "local-origin");
    doc.transact(() => t.delete(0, 2));
    expect(typedSince(60_000)).toBe(" world");
    stop();
  });
  it("another person's text (a remote update) is never in it", () => {
    const { t, stop } = setup();
    const other = new Y.Doc(); Y.applyUpdate(other, Y.encodeStateAsUpdate(t.doc!));
    getFiles(other).get("main.typ")!.insert(0, "THEIRS ");
    Y.applyUpdate(t.doc!, Y.encodeStateAsUpdate(other), "remote");
    expect(t.toString()).toContain("THEIRS"); expect(typedSince(60_000)).toBe("");
    stop();
  });
  it("only the window asked for, and several files are labelled", () => {
    const { doc, t, stop } = setup();
    const u = new Y.Text(""); getFiles(doc).set("notes.typ", u);
    doc.transact(() => t.insert(5, "!"));
    doc.transact(() => u.insert(0, "more"));
    const now = Date.now();
    expect(typedSince(60_000, now)).toBe("main.typ:\n!\n\nnotes.typ:\nmore");
    expect(typedSince(60_000, now + 120_000)).toBe("");
    stop();
  });
  it("is bounded and dropped when the workspace closes", () => {
    const { doc, t, stop } = setup();
    for (let i = 0; i < 30; i++) doc.transact(() => t.insert(0, "x".repeat(1000)));
    expect(typedSince(60_000).length).toBeLessThanOrEqual(20_000);
    stop(); expect(typedSince(60_000)).toBe("");
  });
});
