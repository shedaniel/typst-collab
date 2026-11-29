import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { getAuthors, createThread, getFiles, getThreads } from "@typst-collab/shared";
import { isSafeColor, lightOf, safeColor, safeIcon, safeIdentity, safeName, saneAwarenessUser, NAME_CAP, SAFE_COLOR_FALLBACK } from "./identitySafe";
import { currentByAuthorId, authorResolver } from "~/features/authorship/attribution";
import { ThreadIndex } from "~/features/comments/model";

const HOSTILE_COLORS = [
  "red; background: url(https://evil/x)", "#fff;} body{display:none", "javascript:alert(1)", "url(https://evil/x)", "var(--accent)", "rgb(0,0,0)", "#12345", "#1234567", "#gggggg", " #112233", "#112233 ", "#112233;", "expression(alert(1))",
  "#112233\n} .x{", "", null, undefined, 5, {}, ["#112233"],
];

describe("identity tokens from the document", () => {
  it.each(HOSTILE_COLORS)("a colour like %j becomes the fallback", (c) => expect(safeColor(c)).toBe(SAFE_COLOR_FALLBACK));
  it("only #rrggbb passes, in either case", () => { for (const c of ["#112233", "#ABCDEF", "#0a0B0c"]) { expect(isSafeColor(c)).toBe(true); expect(safeColor(c)).toBe(c); } expect(lightOf("#112233")).toBe("#11223333"); expect(lightOf("evil")).toBe(`${SAFE_COLOR_FALLBACK}33`); });
  it("icons must be preset (the agent's robot included)", () => { expect(safeIcon("fox")).toBe("fox"); expect(safeIcon("robot")).toBe("robot"); for (const i of ["<img src=x onerror=1>", "../../x", "constructor", "__proto__", "", null, 3]) expect(safeIcon(i)).toBe("otter"); });
  it("names are text: controls, direction overrides and zero-width characters go, length is capped", () => {
    expect(safeName("  Ada‮ evol\u0000\n  Lovelace​ ")).toBe("Ada evol Lovelace");
    expect(safeName("x".repeat(500))).toHaveLength(NAME_CAP);
    for (const n of ["", "   ", "‮\u0000", null, undefined, 7, {}]) expect(safeName(n)).toBe("Someone");
    expect(safeName("<img src=x onerror=alert(1)>")).toBe("<img src=x onerror=alert(1)>"); // kept as text: it is only ever rendered as text
  });
  it("a whole identity keeps its other fields (author ids, session ids)", () => {
    const x = safeIdentity({ name: "A", icon: "bad", color: "bad", authorId: "u:1", sessionId: "s", guest: true });
    expect(x).toMatchObject({ name: "A", icon: "otter", color: SAFE_COLOR_FALLBACK, authorId: "u:1", sessionId: "s", guest: true });
  });
  it("a remote awareness user is rewritten in place only when it needs it, with a derived colorLight", () => {
    const ok = { name: "Ada", icon: "fox", color: "#112233", colorLight: "#11223333" };
    expect(saneAwarenessUser(ok)).toBeNull();
    const evil = saneAwarenessUser({ name: "x‮", icon: "<b>", color: "red;position:fixed", colorLight: "url(https://evil)" })!;
    expect(evil).toMatchObject({ name: "x", icon: "otter", color: SAFE_COLOR_FALLBACK, colorLight: `${SAFE_COLOR_FALLBACK}33` });
    expect(saneAwarenessUser({ name: "Ada", icon: "fox", color: "#112233", colorLight: "red" })).toMatchObject({ colorLight: "#11223333" }); // a viewer-supplied colorLight never survives
  });
});

describe("everything built from the shared document is safe", () => {
  it("the `authors` map: hostile colours, icons and names never reach the resolver or the directory", () => {
    const doc = new Y.Doc();
    getAuthors(doc).set("1", { id: "h:evil", name: "Eve‮", icon: "<x>", color: "red;background:url(//evil)", at: 5 } as never);
    getAuthors(doc).set("2", { id: "agent:u:bot", name: "bot (agent)", icon: "robot", color: "#475569", ownerName: "o\u0000wner", kind: "agent", at: 1 } as never);
    const cur = currentByAuthorId(getAuthors(doc).entries());
    expect(cur.get("h:evil")).toMatchObject({ name: "Eve", icon: "otter", color: SAFE_COLOR_FALLBACK });
    expect(cur.get("agent:u:bot")).toMatchObject({ color: "#475569", ownerName: "owner" });
    const a = authorResolver(doc, null)(1);
    expect(a.color).toBe(SAFE_COLOR_FALLBACK); expect(a.name).toBe("Eve"); expect(a.icon).toBe("otter");
  });
  it("threads: the author of the thread and of every message", () => {
    const doc = new Y.Doc();
    getFiles(doc).set("main.typ", new Y.Text("hello world"));
    const id = createThread(doc, { kind: "comment", file: "main.typ", from: 0, to: 5, author: { name: "Eve‮", icon: "bad", color: "red;x:y", authorId: "u:1" } as never, text: "hi" } as never);
    (getThreads(doc).get(id)!.get("messages") as Y.Array<{ author: Record<string, unknown> }>).push([{ id: "m2", author: { name: "z", icon: "<i>", color: "url(x)", sessionId: "s9" }, text: "t", createdAt: 1 } as never]);
    const t = new ThreadIndex(doc).list[0]!;
    expect(t.author).toMatchObject({ name: "Eve", icon: "otter", color: SAFE_COLOR_FALLBACK, authorId: "u:1" });
    expect(t.messages[1]!.author).toMatchObject({ color: SAFE_COLOR_FALLBACK, icon: "otter", sessionId: "s9" }); // ownership fields survive
  });
});
