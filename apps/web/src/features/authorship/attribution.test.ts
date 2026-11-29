import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { getAuthors, getFiles } from "@typst-collab/shared";
import { SERVER_AUTHOR, authorResolver, computeRuns, humansIn, summarize } from "./attribution";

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
    expect(humansIn(runs, resolve, 0, 7)).toEqual([]);
    expect(humansIn(runs, resolve, 5, 20)).toEqual(["Swift Otter"]);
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
});
