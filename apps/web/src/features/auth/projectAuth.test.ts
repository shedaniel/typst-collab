import { describe, expect, it } from "vitest";
import { splitProjects, tabOf, type HomeProject } from "./projectAuth";

const p = (over: Partial<HomeProject>): HomeProject => ({ id: "x", name: "P", createdAt: 1, updatedAt: 1, mainFile: "main.typ", fileCount: 1, ...over });

describe("home tabs", () => {
  it("owned projects are mine, member projects are shared, admin-only visibility is 'other'", () => {
    expect(tabOf(p({ ownerId: "me", role: "owner" }), "me")).toBe("mine");
    expect(tabOf(p({ ownerId: "you", role: "viewer" }), "me")).toBe("shared");
    expect(tabOf(p({ ownerId: "you", role: "owner", viaAdmin: true }), "me")).toBe("other");
    expect(tabOf(p({ ownerId: "you", role: "editor" }), "me")).toBe("shared");
  });
  it("splits a list", () => {
    const r = splitProjects([p({ id: "1", ownerId: "me", role: "owner" }), p({ id: "2", ownerId: "a", role: "commenter" }), p({ id: "3", ownerId: "a", role: "owner", viaAdmin: true })], "me");
    expect([r.mine.length, r.shared.length, r.other.length]).toEqual([1, 1, 1]);
  });
});
