import { describe, expect, it } from "vitest";
import { ApiError } from "~/lib/api";
import { invalidInviteCopy, normalizeUsername, registerErrorMessage, registerProblem, usernameProblem } from "./register";

describe("registration input", () => {
  it("usernames are lower-cased and checked: 3 to 32 of a-z 0-9 . _ -", () => {
    expect(normalizeUsername("  Ada.Love  ")).toBe("ada.love");
    expect(usernameProblem("Ada.Love")).toBeNull(); // upper case is folded, not refused
    expect(usernameProblem("ab")).toMatch(/at least 3/);
    expect(usernameProblem("x".repeat(33))).toMatch(/at most 32/);
    expect(usernameProblem("no spaces")).toMatch(/letters, digits/);
    expect(usernameProblem("")).toMatch(/Choose/);
  });
  it("the whole form: username first, then the password rules", () => {
    expect(registerProblem({ username: "ab", password: "x", again: "x" })).toMatch(/Usernames/);
    expect(registerProblem({ username: "abc", password: "short", again: "short" })).toMatch(/at least 10/);
    expect(registerProblem({ username: "abc", password: "long-enough-1", again: "long-enough-2" })).toMatch(/do not match/);
    expect(registerProblem({ username: "abc", password: "long-enough-1", again: "long-enough-1" })).toBeNull();
  });
});

describe("registration errors", () => {
  it("says what happened, in words", () => {
    expect(registerErrorMessage(new ApiError(409, "username_taken", "x"))).toMatch(/taken/);
    expect(registerErrorMessage(new ApiError(400, "weak_password", "x", { reason: "too_common" }))).toMatch(/too common/);
    expect(registerErrorMessage(new ApiError(403, "registration_closed", "x"))).toMatch(/closed/);
    expect(registerErrorMessage(new ApiError(410, "invite_invalid", "x", { reason: "used" }))).toMatch(/can’t be used/);
    expect(registerErrorMessage(new ApiError(429, "rate_limited", "x", { retryAfterSec: 600 }))).toMatch(/10 minutes/);
  });
  it("every invalid-invite reason has its own title", () => {
    const titles = (["unknown", "expired", "used", "closed", "unavailable"] as const).map((r) => invalidInviteCopy(r).title);
    expect(new Set(titles).size).toBe(5);
  });
});
