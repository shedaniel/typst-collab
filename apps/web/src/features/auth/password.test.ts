import { describe, expect, it } from "vitest";
import { MIN_PASSWORD, passwordProblem, passwordStrength } from "./password";

describe("password guidance", () => {
  it("counts the characters still missing under the minimum", () => {
    expect(passwordStrength("short").label).toBe(`${MIN_PASSWORD - 5} more characters needed`);
    expect(passwordStrength("123456789").label).toBe("1 more character needed");
    expect(passwordStrength("")).toMatchObject({ score: 0 });
  });
  it("flags common passwords, the username and repetition", () => {
    expect(passwordStrength("password1234").score).toBeLessThanOrEqual(1);
    expect(passwordStrength("ada-lovelace-1", "ada-lovelace").label).toBe("Contains your username");
    expect(passwordStrength("aaaaaaaaaaaaaaaa").score).toBe(1);
  });
  it("rates length and variety", () => {
    expect(passwordStrength("garden window").score).toBe(2);
    expect(passwordStrength("garden-window-42").score).toBeGreaterThanOrEqual(3);
    expect(passwordStrength("correct horse battery staple").score).toBe(4);
  });
  it("validates before asking the server", () => {
    expect(passwordProblem("short", "short")).toMatch(/at least 10/);
    expect(passwordProblem("same-password-1", "same-password-1", "same-password-1")).toMatch(/differ/);
    expect(passwordProblem("a-long-password", "a-long-passwor")).toMatch(/do not match/);
    expect(passwordProblem("a-long-password", "a-long-password", "old")).toBeNull();
  });
});
