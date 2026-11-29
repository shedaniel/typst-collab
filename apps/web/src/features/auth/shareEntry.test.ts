import { describe, expect, it } from "vitest";
import { ApiError } from "~/lib/api";
import { describeEntryError, entryChoice } from "./shareEntry";

describe("what a visitor is told about a link that does not open", () => {
  it("unknown link", () => expect(describeEntryError(new ApiError(404, "link_not_found", "x")).kind).toBe("not_found"));
  it("revoked, expired and used-up links are told apart by the server's reason", () => {
    expect(describeEntryError(new ApiError(410, "link_gone", "x", { reason: "revoked" })).title).toMatch(/turned off/);
    expect(describeEntryError(new ApiError(410, "link_gone", "x", { reason: "expired" })).title).toMatch(/expired/);
    expect(describeEntryError(new ApiError(410, "link_gone", "x", { reason: "exhausted" })).title).toMatch(/used up/);
    expect(describeEntryError(new ApiError(410, "link_gone", "x")).kind).toBe("revoked");
  });
  it("a server still in setup, a rate limit and a dead network each have their own words", () => {
    expect(describeEntryError(new ApiError(403, "setup_required", "x")).kind).toBe("setup");
    expect(describeEntryError(new ApiError(429, "rate_limited", "x", { retryAfterSec: 30 })).retryAfter).toBe(30);
    expect(describeEntryError(new ApiError(0, "network", "x")).kind).toBe("network");
    expect(describeEntryError(new Error("boom")).kind).toBe("other");
  });
  it("editor links without an account may be switched off", () => expect(describeEntryError(new ApiError(403, "guest_edit_disabled", "x")).lead).toMatch(/Sign in/));
});

describe("which door the entry card shows", () => {
  it("a signed-in visitor opens the project; a link that wants an account asks for sign-in; otherwise a guest name", () => {
    expect(entryChoice({ requireAccount: false, signedIn: true })).toBe("open");
    expect(entryChoice({ requireAccount: true, signedIn: true })).toBe("open");
    expect(entryChoice({ requireAccount: true, signedIn: false })).toBe("needs-account");
    expect(entryChoice({ requireAccount: false, signedIn: false })).toBe("guest");
  });
});
