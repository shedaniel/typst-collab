import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  acceptSuggestion, addThreadMessage, captureThreadRanges, createThread, deleteThread, editThreadMessage, getFiles, getThreads, listThreads,
  rejectSuggestion, retargetThreads, setThreadResolved, type ClientIdentity,
} from "@typst-collab/shared";
import { ThreadIndex, countThreads, groupByFile, isOpen, matchesFilter, placeOf, type ThreadEntry } from "./model";

const ann: ClientIdentity = { name: "Swift Otter", icon: "otter", color: "#2563eb", kind: "human" };
const bob: ClientIdentity = { name: "Quiet Fox", icon: "fox", color: "#dc2626", kind: "human" };

function project(files: Record<string, string>) {
  const doc = new Y.Doc();
  doc.transact(() => { for (const [p, t] of Object.entries(files)) getFiles(doc).set(p, new Y.Text(t)); });
  return doc;
}
const text = (doc: Y.Doc, p = "main.typ") => getFiles(doc).get(p)!;
const sync = (a: Y.Doc, b: Y.Doc) => { Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))); Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))); };
const entry = (doc: Y.Doc, id: string): ThreadEntry => { const t = listThreads(doc).find((x) => x.id === id)!; return { ...t, place: placeOf(doc, t) }; };
const quoted = (doc: Y.Doc, id: string) => { const p = entry(doc, id).place!; return text(doc).toString().slice(p.from, p.to); };

describe("anchors", () => {
  it("follow their text through local edits before, inside and after the range", () => {
    const doc = project({ "main.typ": "Hello brave new world" });
    const id = createThread(doc, { kind: "comment", file: "main.typ", from: 6, to: 11, author: ann, text: "nice" });
    text(doc).insert(0, "Oh, ");
    text(doc).insert(text(doc).length, "!");
    expect(quoted(doc, id)).toBe("brave");
    text(doc).insert(12, "-ish"); // inside: "Oh, Hello br-ishave"
    expect(quoted(doc, id)).toBe("br-ishave");
  });

  it("survive concurrent edits from another client", () => {
    const a = project({ "main.typ": "alpha beta gamma" });
    const b = new Y.Doc();
    sync(a, b);
    const id = createThread(a, { kind: "comment", file: "main.typ", from: 6, to: 10, author: ann, text: "x" });
    text(b).insert(0, "zero "); // concurrent, before the anchor
    text(b).insert(text(b).length, " delta");
    sync(a, b);
    expect(quoted(a, id)).toBe("beta");
    expect(quoted(b, id)).toBe("beta");
  });

  it("mark threads orphaned when their text is deleted; pins stay put", () => {
    const doc = project({ "main.typ": "one two three" });
    const c = createThread(doc, { kind: "comment", file: "main.typ", from: 4, to: 7, author: ann, text: "two?" });
    const pin = createThread(doc, { kind: "pin", file: "main.typ", from: 8, to: 8, author: ann });
    text(doc).delete(3, 4); // removes " two"
    expect(entry(doc, c).place?.orphaned).toBe(true);
    expect(entry(doc, pin).place).toMatchObject({ from: 4, to: 4, orphaned: false });
    getFiles(doc).delete("main.typ");
    expect(entry(doc, pin).place).toBeNull();
  });

  it("are carried over when a file is moved (server move = new Y.Text)", () => {
    const doc = project({ "a.typ": "first line\nsecond line" });
    const id = createThread(doc, { kind: "comment", file: "a.typ", from: 11, to: 17, author: ann, text: "hm" });
    doc.transact(() => {
      const ranges = captureThreadRanges(doc, ["a.typ"]);
      const content = getFiles(doc).get("a.typ")!.toString();
      getFiles(doc).delete("a.typ");
      getFiles(doc).set("ch/b.typ", new Y.Text(content));
      retargetThreads(doc, new Map([["a.typ", "ch/b.typ"]]), ranges);
    });
    const e = entry(doc, id);
    expect(e.anchor.file).toBe("ch/b.typ");
    expect(getFiles(doc).get("ch/b.typ")!.toString().slice(e.place!.from, e.place!.to)).toBe("second");
  });

  it("ThreadIndex re-resolves only the edited file and notifies", () => {
    const doc = project({ "main.typ": "abc def", "b.typ": "xyz" });
    const ix = new ThreadIndex(doc);
    const id = createThread(doc, { kind: "comment", file: "main.typ", from: 4, to: 7, author: ann, text: "t" });
    ix.flush();
    let calls = 0;
    ix.subscribe(() => calls++);
    text(doc).insert(0, "__");
    ix.flush();
    expect(ix.get(id)?.place).toMatchObject({ from: 6, to: 9 });
    text(doc, "b.typ").insert(0, "!");
    ix.flush();
    expect(calls).toBe(1); // unrelated file: no change, no notification
    ix.destroy();
  });
});

describe("threads", () => {
  it("accept applies the replacement in one undoable step (text + status)", () => {
    const doc = project({ "main.typ": "The quick fox" });
    const um = new Y.UndoManager(text(doc));
    const id = createThread(doc, { kind: "suggestion", file: "main.typ", from: 4, to: 9, author: ann, replacement: "slow" });
    um.addToScope(getThreads(doc));
    expect(acceptSuggestion(doc, id, um)).toBe(true);
    expect(text(doc).toString()).toBe("The slow fox");
    expect(entry(doc, id).suggestion?.status).toBe("accepted");
    expect(acceptSuggestion(doc, id)).toBe(false); // only once
    um.undo();
    expect(text(doc).toString()).toBe("The quick fox");
    expect(entry(doc, id).suggestion?.status).toBe("open");
    expect(isOpen(entry(doc, id))).toBe(true);
  });

  it("an empty replacement deletes; reject leaves the text", () => {
    const doc = project({ "main.typ": "keep drop keep" });
    const del = createThread(doc, { kind: "suggestion", file: "main.typ", from: 4, to: 9, author: ann, replacement: "" });
    const rej = createThread(doc, { kind: "suggestion", file: "main.typ", from: 0, to: 4, author: bob, replacement: "KEEP" });
    expect(acceptSuggestion(doc, del)).toBe(true);
    expect(text(doc).toString()).toBe("keep keep");
    expect(rejectSuggestion(doc, rej, ann)).toBe(true);
    expect(text(doc).toString()).toBe("keep keep");
    expect(entry(doc, rej)).toMatchObject({ resolved: true, suggestion: { status: "rejected" } });
  });

  it("edits messages in place and deletes threads", () => {
    const doc = project({ "main.typ": "x" });
    const id = createThread(doc, { kind: "comment", file: "main.typ", from: 0, to: 1, author: ann, text: "frist" });
    addThreadMessage(doc, id, bob, "typo");
    const first = entry(doc, id).messages[0]!;
    expect(editThreadMessage(doc, id, first.id, "first")).toBe(true);
    const msgs = entry(doc, id).messages;
    expect(msgs.map((m) => m.text)).toEqual(["first", "typo"]);
    expect(msgs[0]!.editedAt).toBeTypeOf("number");
    deleteThread(doc, id);
    expect(listThreads(doc)).toHaveLength(0);
  });
});

describe("panel filters", () => {
  const doc = project({ "main.typ": "aaaa bbbb cccc", "ch/x.typ": "zzzz" });
  const a = createThread(doc, { kind: "comment", file: "main.typ", from: 5, to: 9, author: ann, text: "about b" });
  const b = createThread(doc, { kind: "suggestion", file: "main.typ", from: 0, to: 4, author: bob, replacement: "AAAA" });
  const c = createThread(doc, { kind: "pin", file: "ch/x.typ", from: 0, to: 0, author: bob, text: "look here" });
  setThreadResolved(doc, c, true, ann);
  addThreadMessage(doc, b, ann, "ok by me");
  const all = [a, b, c].map((id) => entry(doc, id));
  const f = { status: "all", kind: "all", mine: false, query: "" } as const;

  it("filter by status, kind, mine and search", () => {
    expect(all.filter((e) => matchesFilter(e, { ...f, status: "open" }, ann.name)).map((e) => e.id)).toEqual([a, b]);
    expect(all.filter((e) => matchesFilter(e, { ...f, status: "resolved" }, ann.name)).map((e) => e.id)).toEqual([c]);
    expect(all.filter((e) => matchesFilter(e, { ...f, kind: "suggestion" }, ann.name)).map((e) => e.id)).toEqual([b]);
    expect(all.filter((e) => matchesFilter(e, { ...f, mine: true }, bob.name)).map((e) => e.id)).toEqual([b, c]);
    expect(all.filter((e) => matchesFilter(e, { ...f, mine: true }, ann.name)).map((e) => e.id)).toEqual([a, b]); // replied counts
    expect(all.filter((e) => matchesFilter(e, { ...f, query: "LOOK" }, ann.name)).map((e) => e.id)).toEqual([c]);
  });

  it("group by file in position order and count", () => {
    const g = groupByFile(all);
    expect(g.map((x) => x.file)).toEqual(["ch/x.typ", "main.typ"]);
    expect(g[1]!.threads.map((t) => t.id)).toEqual([b, a]);
    expect(countThreads(all)).toMatchObject({ open: 2, resolved: 1, comment: 1, suggestion: 1, pin: 1, all: 3 });
  });
});
