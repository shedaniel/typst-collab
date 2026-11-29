import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createThread, getFiles, listThreads, resolveAnchor, type AgentChange, type AgentHunk } from "@typst-collab/shared";
import { groupChanges, hunkStates, hunksOf, minimalEdit } from "./model";
import { revertGroup, revertOne } from "./revert";

const agent = { name: "claude-code (agent)", icon: "robot", color: "#0891b2", kind: "agent" as const };
const human = { name: "Brian", icon: "bear", color: "#dc2626", kind: "human" as const };

/** What the server records for one operation: the single changed line block + 2 lines of context on each side (1-based starts). */
function hunkOf(before: string, after: string): AgentHunk {
  const a = before.split("\n"), b = after.split("\n");
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const oldBlock = a.slice(s, a.length - e), newBlock = b.slice(s, b.length - e);
  return {
    oldStart: s + 1, newStart: s + 1, oldText: oldBlock.join("\n"), newText: newBlock.join("\n"), oldLines: oldBlock.length, newLines: newBlock.length,
    beforeContext: b.slice(Math.max(0, s - 2), s), afterContext: b.slice(b.length - e, b.length - e + 2),
  };
}

let nextId = 1;
const change = (kind: AgentChange["kind"], path: string, extra: Partial<AgentChange> = {}): AgentChange => ({ id: nextId++, sessionId: "s1", at: Date.now(), actor: agent, kind, path, ...extra });

/** A doc where the agent edits `main.typ` through recorded operations. */
function project(text: string) {
  const doc = new Y.Doc();
  getFiles(doc).set("main.typ", new Y.Text(text));
  const t = getFiles(doc).get("main.typ")!;
  const log: AgentChange[] = [];
  const agentEdit = (next: string) => {
    const h = hunkOf(t.toString(), next);
    doc.transact(() => { t.delete(0, t.length); t.insert(0, next); }, "server");
    log.push(change("edit", "main.typ", { hunks: [h] }));
  };
  return { doc, t, log, agentEdit };
}

const BASE = ["= Report", "", "Intro line.", "The results were good.", "Middle line.", "Another line.", "Last line.", ""].join("\n");

describe("agent-only review with interleaved human edits", () => {
  it("reverts the agent's hunk and keeps human edits above and below it", () => {
    const { doc, t, log, agentEdit } = project(BASE);
    agentEdit(BASE.replace("were good", "were excellent"));
    t.insert(0, "Brian's title note\n");                                     // human, above
    t.insert(t.toString().indexOf("Last line."), "Brian added this.\n");      // human, below
    const g = groupChanges(log)[0]!;
    expect(g).toMatchObject({ path: "main.typ", added: 1, removed: 1 });
    const [state] = hunkStates(t.toString(), hunksOf(g));
    expect(state).toEqual({ kind: "revertable", line: 5 });
    const r = revertOne(doc, "main.typ", log[0]!.hunks![0]!);
    expect(r.applied).toBe(1);
    expect(t.toString()).toBe(`Brian's title note\n${BASE.replace("Last line.", "Brian added this.\nLast line.")}`);
  });

  it("still reverts when a person edited the lines right around the hunk", () => {
    const { doc, t, log, agentEdit } = project(BASE);
    agentEdit(BASE.replace("were good", "were excellent"));
    const s = t.toString();
    t.delete(s.indexOf("Intro line."), "Intro line.".length);
    t.insert(s.indexOf("Intro line."), "Intro, reworded by Brian.");
    expect(revertOne(doc, "main.typ", log[0]!.hunks![0]!).applied).toBe(1);
    expect(t.toString()).toContain("Intro, reworded by Brian.\nThe results were good.");
  });

  it("refuses to revert when a person edited inside the hunk", () => {
    const { doc, t, log, agentEdit } = project(BASE);
    agentEdit(BASE.replace("were good", "were excellent"));
    t.insert(t.toString().indexOf("excellent") + "excellent".length, " (Brian checked)");
    const g = groupChanges(log)[0]!;
    expect(hunkStates(t.toString(), hunksOf(g))[0]).toEqual({ kind: "changed" });
    const before = t.toString();
    const r = revertGroup(doc, g);
    expect(r).toMatchObject({ applied: 0, skipped: [{ path: "main.typ", reason: "changed" }] });
    expect(t.toString()).toBe(before);
  });

  it("knows a hunk the agent rewrote itself (superseded) and reverts the file newest-first", () => {
    const { doc, t, log, agentEdit } = project(BASE);
    agentEdit(BASE.replace("were good", "were excellent"));
    agentEdit(t.toString().replace("were excellent", "were outstanding"));
    agentEdit(t.toString().replace("Another line.", "Another line.\nAgent paragraph."));
    t.insert(0, "Human first line\n");
    const g = groupChanges(log)[0]!;
    expect(hunkStates(t.toString(), hunksOf(g)).map((s) => s.kind)).toEqual(["superseded", "revertable", "revertable"]);
    const r = revertGroup(doc, g);
    expect(r).toMatchObject({ applied: 3, skipped: [] });
    expect(t.toString()).toBe(`Human first line\n${BASE}`);
  });

  it("reports hunks that are already reverted", () => {
    const { doc, t, log, agentEdit } = project(BASE);
    agentEdit(BASE.replace("Middle line.", "Middle line.\nInserted by agent."));
    revertOne(doc, "main.typ", log[0]!.hunks![0]!);
    expect(t.toString()).toBe(BASE);
    expect(hunkStates(t.toString(), hunksOf(groupChanges(log)[0]!))[0]).toEqual({ kind: "reverted" });
  });

  it("is one undoable transaction per file", () => {
    const { doc, t, log, agentEdit } = project(BASE);
    agentEdit(BASE.replace("were good", "were excellent"));
    agentEdit(t.toString().replace("Last line.", "Final line."));
    const after = t.toString();
    const um = new Y.UndoManager(getFiles(doc), { trackedOrigins: new Set(["review-revert"]) });
    revertGroup(doc, groupChanges(log)[0]!);
    expect(t.toString()).toBe(BASE);
    expect(um.undoStack).toHaveLength(1);
    um.undo();
    expect(t.toString()).toBe(after);
  });

  it("keeps the Yjs identity of untouched text (comments on human text survive a revert)", () => {
    const { doc, t, log, agentEdit } = project(BASE);
    agentEdit(BASE.replace("were good", "were excellent"));
    const at = t.toString().indexOf("Middle line.");
    const id = createThread(doc, { kind: "comment", file: "main.typ", from: at, to: at + 6, author: human, text: "hm" });
    revertOne(doc, "main.typ", log[0]!.hunks![0]!);
    const r = resolveAnchor(doc, listThreads(doc).find((x) => x.id === id)!.anchor)!;
    expect(t.toString().slice(r.from, r.to)).toBe("Middle");
  });
});

describe("files the agent created, deleted and moved", () => {
  it("deletes a created file only when unchanged since, otherwise asks", () => {
    const doc = new Y.Doc();
    getFiles(doc).set("a.typ", new Y.Text("agent text\n"));
    getFiles(doc).set("b.typ", new Y.Text("agent text\n"));
    getFiles(doc).get("b.typ")!.insert(0, "Brian: ");
    const log = [change("create", "a.typ", { content: "agent text\n" }), change("create", "b.typ", { content: "agent text\n" })];
    const [a, b] = groupChanges(log);
    expect(revertGroup(doc, a!).applied).toBe(1);
    expect(getFiles(doc).has("a.typ")).toBe(false);
    expect(revertGroup(doc, b!)).toMatchObject({ applied: 0, keptCreated: ["b.typ"] });
    expect(revertGroup(doc, b!, { deleteCreated: true }).applied).toBe(1);
  });

  it("restores deleted files and moves files back, following the path through moves", () => {
    const doc = new Y.Doc();
    getFiles(doc).set("ch/new.typ", new Y.Text("one\ntwo\n"));
    const log = [change("delete", "old.typ", { content: "gone\n" }), change("move", "ch/new.typ", { fromPath: "draft.typ" })];
    const groups = groupChanges(log);
    expect(groups.map((g) => [g.path, g.origin])).toEqual([["ch/new.typ", "draft.typ"], ["old.typ", "old.typ"]]);
    for (const g of groups) revertGroup(doc, g);
    expect([...getFiles(doc).keys()].sort()).toEqual(["draft.typ", "old.typ"]);
    expect(getFiles(doc).get("draft.typ")!.toString()).toBe("one\ntwo\n");
  });
});

describe("minimalEdit", () => {
  it("touches only the differing region", () => {
    expect(minimalEdit("abc XYZ def", "abc Q def")).toEqual({ from: 4, to: 7, insert: "Q" });
    expect(minimalEdit("same", "same")).toBeNull();
  });
});

describe("already reverted, with the context reworded since", () => {
  it("is recognised as reverted rather than changed", () => {
    const { doc, t, log, agentEdit } = project(BASE);
    agentEdit(BASE.replace("were good", "were excellent"));
    const at = t.toString().indexOf("Intro line.") + "Intro line.".length;
    t.insert(at, " Brian was here.");
    revertOne(doc, "main.typ", log[0]!.hunks![0]!);
    expect(hunkStates(t.toString(), hunksOf(groupChanges(log)[0]!))[0]).toEqual({ kind: "reverted" });
  });
});
