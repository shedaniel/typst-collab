import { describe, expect, it, vi } from "vitest";
import { matchesOwner, nextSelection, ownersLabel, transferBody, transferMany, transferSummary } from "./ownership-transfer";
import { LINK_ROLE_OPTIONS, ROLE_OPTIONS, grantableRoles, roleLabel } from "./share";
import { homeSubtitle, emptyProjectsText } from "../home/copy";

describe("the transfer request", () => {
  it("shapes the body for POST /api/projects/:id/transfer: new owner by id, and what the previous owner stays as", () => {
    expect(transferBody("u2", false)).toEqual({ userId: "u2", keepAccess: false });
    expect(transferBody("u2", "editor")).toEqual({ userId: "u2", keepAccess: true, keepAccessRole: "editor" });
    expect(transferBody("u2", "manager")).toEqual({ userId: "u2", keepAccess: true, keepAccessRole: "manager" });
  });
  it("a bulk transfer sends one request per project, in order, and never stops at a failure", async () => {
    const send = vi.fn(async (id: string, _body?: unknown) => { if (id === "b") throw new Error("storage is full"); });
    const progress: number[] = [];
    const out = await transferMany([{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C" }], "me", "editor", send, (d) => progress.push(d));
    expect(send.mock.calls.map((c) => c[0])).toEqual(["a", "b", "c"]);
    expect(send.mock.calls.every((c) => JSON.stringify(c[1]) === JSON.stringify({ userId: "me", keepAccess: true, keepAccessRole: "editor" }))).toBe(true);
    expect(out.map((o) => o.ok)).toEqual([true, false, true]); expect(out[1]!.error).toBe("storage is full"); expect(progress).toEqual([1, 2, 3]);
  });
  it("sums up what moved, in the plural and the singular", () => {
    expect(transferSummary([{ id: "a", name: "Thesis", ok: true }], "Ada", false).title).toBe("“Thesis” is now owned by Ada");
    expect(transferSummary([{ id: "a", name: "A", ok: true }, { id: "b", name: "B", ok: true }], "", true).title).toBe("2 projects are now owned by you");
    const s = transferSummary([{ id: "a", name: "A", ok: true }, { id: "b", name: "B", ok: false, error: "nope" }], "Ada", false);
    expect(s).toMatchObject({ failed: true, title: "Moved 1 of 2 projects to Ada" }); expect(s.detail).toContain("“B”: nope");
  });
  it("says who owns a selection", () => {
    expect(ownersLabel([{ ownerName: "admin" }, { ownerName: "admin" }])).toBe("admin");
    expect(ownersLabel([{ ownerName: "admin" }, { ownerName: "Ada" }])).toBe("admin and Ada");
    expect(ownersLabel([{ ownerName: "a" }, { ownerName: "b" }, { ownerName: "c" }])).toBe("3 different owners");
  });
});

describe("selecting rows and filtering by owner", () => {
  const ids = ["a", "b", "c", "d", "e"];
  it("a click toggles one row; Shift extends from the last click, and un-ticks a range the same way", () => {
    let s = nextSelection(new Set(), ids, "b", null, false); expect([...s]).toEqual(["b"]);
    s = nextSelection(s, ids, "d", "b", true); expect([...s].sort()).toEqual(["b", "c", "d"]);
    s = nextSelection(s, ids, "c", "d", false); expect([...s].sort()).toEqual(["b", "d"]);
    s = nextSelection(new Set(ids), ids, "b", "d", true); expect([...s].sort()).toEqual(["a", "e"]);
  });
  it("the owner filter", () => {
    expect([matchesOwner("any", null, "me"), matchesOwner("not-me", "u2", "me"), matchesOwner("not-me", "me", "me"), matchesOwner("user:u2", "u2", "me"), matchesOwner("user:u2", "u3", "me")]).toEqual([true, true, false, true, false]);
  });
});

describe("roles in the Share dialog", () => {
  it("the Admin role is offered to members but never to share links", () => {
    expect(ROLE_OPTIONS.map((o) => o.id)).toEqual(["viewer", "commenter", "editor", "manager"]);
    expect(LINK_ROLE_OPTIONS.map((o) => o.id)).toEqual(["viewer", "commenter", "editor"]);
    expect(ROLE_OPTIONS.find((o) => o.id === "manager")).toMatchObject({ label: "Admin", hint: "Can manage sharing, but cannot delete or transfer the project." });
  });
  it("whoever may manage members may grant every role; nobody else grants any", () => {
    expect(grantableRoles(true).map((o) => o.id)).toContain("manager"); expect(grantableRoles(false)).toEqual([]);
  });
  it("labels", () => { expect([roleLabel("manager"), roleLabel("owner"), roleLabel("editor")]).toEqual(["Admin", "Owner", "Editor"]); });
});

describe("the home subtitle", () => {
  const base = { accounts: true, admin: false, total: 0, mine: 0, shared: 0 } as const;
  it("none mode keeps the network wording, with the singular", () => {
    expect(homeSubtitle({ ...base, accounts: false, tab: "mine", total: 30 })).toBe("30 documents, open to everyone on this network");
    expect(homeSubtitle({ ...base, accounts: false, tab: "mine", total: 1 })).toBe("1 document, open to everyone on this network");
    expect(homeSubtitle({ ...base, accounts: false, tab: "mine", total: 0 })).toMatch(/open to everyone on this network/);
  });
  it("accounts mode describes the open tab and never claims the network can edit", () => {
    expect(homeSubtitle({ ...base, tab: "mine", mine: 12, total: 40 })).toBe("12 projects, owned by you");
    expect(homeSubtitle({ ...base, tab: "mine", mine: 1 })).toBe("1 project, owned by you");
    expect(homeSubtitle({ ...base, tab: "mine" })).toBe("No projects yet");
    expect(homeSubtitle({ ...base, tab: "shared", shared: 5 })).toBe("5 projects shared with you");
    expect(homeSubtitle({ ...base, tab: "shared", shared: 1 })).toBe("1 project shared with you");
    expect(homeSubtitle({ ...base, tab: "shared" })).toBe("Nothing has been shared with you yet");
    expect(homeSubtitle({ ...base, admin: true, tab: "all", total: 30, mine: 4 })).toBe("30 projects on this server, 4 owned by you");
    expect(homeSubtitle({ ...base, admin: true, tab: "all", total: 1 })).toBe("1 project on this server");
    for (const t of ["mine", "shared", "all"] as const) expect(homeSubtitle({ ...base, tab: t, total: 3, mine: 1, shared: 2 })).not.toMatch(/network/);
  });
  it("the empty state", () => {
    expect(emptyProjectsText(false)).toMatch(/Everyone on your network/); expect(emptyProjectsText(true)).not.toMatch(/network/);
  });
});
