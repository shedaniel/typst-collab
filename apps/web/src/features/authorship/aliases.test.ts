import { describe, expect, it } from "vitest";
import type { Author } from "./attribution";
import { buildAuthorRows, mergePlan, resolveAlias, sameNameGroups, wouldCycle, type AuthorAlias } from "./aliases";
import { aggregateShares, UNKNOWN_AUTHOR } from "../wordcount/shares";

const au = (key: string, name: string, kind: Author["kind"] = "human"): Author => ({ key, name, color: "#336699", icon: "otter", kind });
const map = (...a: AuthorAlias[]) => new Map(a.map((x) => [x.fromId, x]));
const none = () => undefined;

describe("alias resolution", () => {
  const brian1 = au("h:1", "Brian"), brian2 = au("h:2", "Brian"), server = au("~server", "Server / agent", "server");
  it("an author with no alias is itself", () => { expect(resolveAlias(map(), brian1, none)).toBe(brian1); });
  it("assigns to an account: the target's name, icon and colour from the alias when the document has no entry for it", () => {
    const r = resolveAlias(map({ fromId: "~server", toUserId: "9", toName: "Ada", toIcon: "fox", toColor: "#aa0000" }), server, none);
    expect(r).toMatchObject({ key: "u:9", name: "Ada", icon: "fox", color: "#aa0000", kind: "human" });
  });
  it("prefers the account's current entry in the document", () => {
    const current = au("u:9", "Ada L.");
    expect(resolveAlias(map({ fromId: "h:1", toUserId: "9", toName: "Ada" }), brian1, (id) => (id === "u:9" ? current : undefined))).toBe(current);
  });
  it("merges one author into another, following a chain, and stops at a loop", () => {
    const byId = (id: string) => ({ "h:2": brian2, "h:3": au("h:3", "Brian K.") }[id]);
    expect(resolveAlias(map({ fromId: "h:1", toAuthorId: "h:2" }, { fromId: "h:2", toAuthorId: "h:3" }), brian1, byId).key).toBe("h:3");
    const loop = resolveAlias(map({ fromId: "h:1", toAuthorId: "h:2" }, { fromId: "h:2", toAuthorId: "h:1" }), brian1, (id) => (id === "h:2" ? brian2 : id === "h:1" ? brian1 : undefined));
    expect(["h:1", "h:2"]).toContain(loop.key);
  });
  it("detects what would make a loop", () => {
    const a = map({ fromId: "h:2", toAuthorId: "h:1" });
    expect(wouldCycle(a, "h:1", "h:2")).toBe(true); expect(wouldCycle(a, "h:3", "h:2")).toBe(false);
  });
});

describe("shares under aliases", () => {
  it("words of merged authors add up under the target, and the total is unchanged", () => {
    const people: Record<number, Author> = { 1: au("h:1", "Brian"), 2: au("h:2", "Brian"), 3: au("h:3", "Daniel") };
    const aliases = map({ fromId: "h:2", toAuthorId: "h:1" });
    const resolve = (c: number) => resolveAlias(aliases, people[c]!, (id) => Object.values(people).find((p) => p.key === id));
    const { total, rows } = aggregateShares([{ 1: 700, 2: 500, 3: 300 }], resolve);
    expect(total).toBe(1500);
    expect(rows.map((r) => [r.author.key, r.words])).toEqual([["h:1", 1200], ["h:3", 300]]);
  });
  it("text from before tracking (client -1) can be assigned to a person too", () => {
    const aliases = map({ fromId: UNKNOWN_AUTHOR.key, toUserId: "u1", toName: "Ada" });
    const { rows } = aggregateShares([{ [-1]: 40, 1: 10 }], () => au("h:1", "Brian"), (a) => resolveAlias(aliases, a, none));
    expect(rows[0]).toMatchObject({ words: 40 }); expect(rows[0]!.author.name).toBe("Ada");
  });
});

describe("the authors dialog model", () => {
  const raw = [
    { key: "h:1", author: au("h:1", "Daniel"), words: 1635 }, { key: "~server", author: au("~server", "Server / agent", "server"), words: 1165 },
    { key: "h:2", author: au("h:2", "Brian"), words: 708 }, { key: "h:3", author: au("h:3", "Brian"), words: 496 }, { key: "u:7", author: au("u:7", "Daniel"), words: 440 },
  ];
  const rows = buildAuthorRows([], raw, map());
  it("accounts cannot be re-assigned; anonymous authors and server text can", () => {
    expect(rows.find((r) => r.id === "u:7")!.reassignable).toBe(false);
    expect(rows.find((r) => r.id === "~server")!.reassignable).toBe(true);
  });
  it("suggests the same-name duplicates and merges them into the biggest (an account first)", () => {
    const groups = sameNameGroups(rows);
    expect(groups.map((g) => g.map((r) => r.id).sort())).toEqual([["h:1", "u:7"], ["h:2", "h:3"]]);
    expect(mergePlan(groups, map())).toEqual(expect.arrayContaining([{ fromId: "h:3", toId: "h:2" }, { fromId: "h:1", toId: "u:7" }]));
    expect(mergePlan(groups, map())).toHaveLength(2);
  });
  it("authors that are already merged are not suggested again", () => {
    const merged = buildAuthorRows([], raw, map({ fromId: "h:3", toAuthorId: "h:2" }));
    expect(sameNameGroups(merged).map((g) => g.map((r) => r.id).sort())).toEqual([["h:1", "u:7"]]);
  });
});
