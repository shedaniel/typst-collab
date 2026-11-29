import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { getAuthors, getFiles } from "@typst-collab/shared";
import { SERVER_AUTHOR, authorResolver, computeRuns, currentByAuthorId, summarize } from "./attribution";

const sync = (a: Y.Doc, b: Y.Doc) => { Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))); Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))); };

function twoWriters() {
  const server = new Y.Doc();
  getFiles(server).set("main.typ", new Y.Text("Template. "));
  const ann = new Y.Doc(), bob = new Y.Doc();
  sync(server, ann); sync(server, bob);
  getAuthors(ann).set(String(ann.clientID), { name: "Swift Otter", icon: "otter", color: "#2563eb", kind: "human" });
  new Y.PermanentUserData(bob).setUserMapping(bob, bob.clientID, "Quiet Fox", { filter: () => false });
  getFiles(ann).get("main.typ")!.insert(10, "Ann wrote this. ");
  sync(ann, bob);
  getFiles(bob).get("main.typ")!.insert(26, "Bob too.");
  getFiles(bob).get("main.typ")!.delete(0, 3); // "plate. Ann…"
  sync(ann, bob);
  return { ann, bob };
}

describe("attribution", () => {
  it("attributes live text to clients and names them (authors map, then PermanentUserData, else server)", () => {
    const { ann } = twoWriters();
    const t = getFiles(ann).get("main.typ")!;
    const runs = computeRuns(t);
    const resolve = authorResolver(ann, new Y.PermanentUserData(ann));
    const s = t.toString();
    expect(runs.map((r) => [resolve(r.client).name, s.slice(r.from, r.to)])).toEqual([
      [SERVER_AUTHOR.name, "plate. "], ["Swift Otter", "Ann wrote this. "], ["Quiet Fox", "Bob too."],
    ]);
    expect(runs[runs.length - 1]!.to).toBe(s.length);
    expect(summarize(runs, resolve).map((x) => [x.author.name, x.chars])).toEqual([["Swift Otter", 16], ["Quiet Fox", 8], [SERVER_AUTHOR.name, 7]]);
  });

  it("survives a reload from the compacted state (clientIDs are kept in the encoded structs)", () => {
    const { ann } = twoWriters();
    const reloaded = new Y.Doc();
    Y.applyUpdate(reloaded, Y.encodeStateAsUpdate(ann));
    const runs = computeRuns(getFiles(reloaded).get("main.typ")!);
    const resolve = authorResolver(reloaded, new Y.PermanentUserData(reloaded));
    expect(runs.map((r) => resolve(r.client).name)).toEqual([SERVER_AUTHOR.name, "Swift Otter", "Quiet Fox"]);
  });

  it("reflects renames through the authors map", () => {
    const { ann } = twoWriters();
    getAuthors(ann).set(String(ann.clientID), { name: "Brave Otter", icon: "otter", color: "#059669", kind: "human" });
    const resolve = authorResolver(ann, null);
    expect(resolve(ann.clientID)).toMatchObject({ name: "Brave Otter", color: "#059669", kind: "human" });
  });

  it("keys authors by a stable id: two sessions of one author are one author, and the newest entry colours all their text", () => {
    const { ann, bob } = twoWriters();
    // Bob, in a past session (this clientID) and now (a new one), is the same author "h:bob"
    getAuthors(ann).set(String(bob.clientID), { id: "h:bob", name: "Quiet Fox", icon: "fox", color: "#dc2626", kind: "human", at: 100 });
    const later = new Y.Doc();
    Y.applyUpdate(later, Y.encodeStateAsUpdate(ann));
    getAuthors(ann).set(String(later.clientID), { id: "h:bob", name: "Bold Fox", icon: "fox", color: "#7c3aed", kind: "human", at: 200 });
    const t = getFiles(ann).get("main.typ")!;
    const runs = computeRuns(t);
    const resolve = authorResolver(ann, null);
    const bobRun = runs.find((r) => r.client === bob.clientID)!;
    // the old session's text shows the CURRENT name and colour, under one stable key
    expect(resolve(bobRun.client)).toMatchObject({ key: "h:bob", name: "Bold Fox", color: "#7c3aed" });
    expect(resolve(later.clientID).key).toBe("h:bob");
  });

  it("a map update restyles without re-attributing: same runs, new colours from a fresh resolver", () => {
    const { ann } = twoWriters();
    getAuthors(ann).set(String(ann.clientID), { id: "h:ann", name: "Swift Otter", icon: "otter", color: "#2563eb", kind: "human", at: 1 });
    const runs = computeRuns(getFiles(ann).get("main.typ")!);
    const before = authorResolver(ann, null);
    const annRun = runs.find((r) => before(r.client).key === "h:ann")!;
    expect(before(annRun.client).color).toBe("#2563eb");
    getAuthors(ann).set(String(ann.clientID), { id: "h:ann", name: "Swift Otter", icon: "otter", color: "#db2777", kind: "human", at: 2 }); // colour change only
    const after = authorResolver(ann, null);
    expect(after(annRun.client).color).toBe("#db2777");
    expect(computeRuns(getFiles(ann).get("main.typ")!)).toEqual(runs); // nothing about who wrote what changed
  });

  it("older entries without an id are keyed by name; agents are recognised", () => {
    const m = currentByAuthorId([["1", { name: "Old", icon: "fox", color: "#111111", kind: "human" }], ["2", { id: "agent:claude-code", name: "claude-code (agent)", icon: "robot", color: "#222222", kind: "agent" }]]);
    expect([...m.keys()].sort()).toEqual(["agent:claude-code", "n:Old"]);
    const doc = new Y.Doc();
    getAuthors(doc).set(String(doc.clientID), { id: "agent:claude-code", name: "claude-code (agent)", icon: "robot", color: "#222222", kind: "agent" });
    expect(authorResolver(doc, null)(doc.clientID)).toMatchObject({ kind: "agent", icon: "robot", key: "agent:claude-code" });
  });
});
