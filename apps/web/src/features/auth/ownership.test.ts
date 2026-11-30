// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyAccountIdentity, applyGuestIdentity } from "~/lib/identity";
import { resetAuthForTests, useAuth } from "~/lib/auth";
import { authorStamp, isMine } from "./ownership";

beforeEach(() => resetAuthForTests());
afterEach(() => resetAuthForTests());

describe("own messages", () => {
  it("none mode compares display names, as before, and stamps nothing", () => {
    expect(isMine({ name: "Swift Otter" }, "Swift Otter")).toBe(true);
    expect(isMine({ name: "Other" }, "Swift Otter")).toBe(false);
    expect(authorStamp()).toEqual({});
  });
  it("an account matches by author id, not by name", () => {
    useAuth.setState({ mode: "accounts", me: { user: { id: "u1" } as never, mustChangePassword: false, setupRequired: false } });
    applyAccountIdentity({ id: "u1", displayName: "Ada", icon: "fox", color: "#111" });
    expect(isMine({ name: "Someone Else", authorId: "u:u1" }, "Ada")).toBe(true);
    expect(isMine({ name: "Ada", authorId: "u:u2" }, "Ada")).toBe(false); // the same name is not the same person
    expect(isMine({ name: "Old name", userId: "u1" }, "Ada")).toBe(true); // legacy field
    expect(authorStamp()).toEqual({ authorId: "u:u1" });
  });
  it("a guest matches by session id: another guest with the same name owns nothing of yours, and renaming orphans nothing", () => {
    useAuth.setState({ mode: "accounts" });
    applyGuestIdentity({ name: "Gina", icon: "fox", color: "#111", authorId: "g:l1:Gina", sessionId: "s-1" });
    expect(isMine({ name: "Gina", sessionId: "s-1", guest: true }, "Gina")).toBe(true);
    expect(isMine({ name: "Gina", sessionId: "s-2", guest: true }, "Gina")).toBe(false);
    expect(isMine({ name: "Gina", authorId: "g:l1:Gina" }, "Gina")).toBe(false); // no session id: not editable over REST
    expect(authorStamp()).toEqual({ authorId: "g:l1:Gina", guest: true, sessionId: "s-1" });
    applyGuestIdentity({ name: "Gina G", icon: "fox", color: "#111", authorId: "g:l1:Gina G", sessionId: "s-1" });
    expect(isMine({ name: "Gina", sessionId: "s-1", guest: true }, "Gina G")).toBe(true);
  });
});
