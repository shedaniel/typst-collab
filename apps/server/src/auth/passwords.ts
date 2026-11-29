import type { AuthConfig } from "./types";

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 256;

/** A small denylist of the most common passwords that are long enough to pass the length rule (all lower-case, compared case-insensitively). */
const COMMON = new Set([
  "1234567890", "12345678910", "123456789012", "0123456789", "0987654321", "1111111111", "0000000000", "1234512345", "123123123123",
  "qwertyuiop", "qwerty1234", "qwerty12345", "qwertyuiop123", "asdfghjkl1", "asdfghjklq", "zxcvbnm123", "1q2w3e4r5t", "1qaz2wsx3edc", "q1w2e3r4t5", "qazwsxedc123",
  "password12", "password123", "password1234", "password12345", "passw0rd123", "p@ssw0rd123", "p@ssword12", "password!1", "password01", "password11", "mypassword", "mypassword1", "mypassword123",
  "iloveyou12", "iloveyou123", "letmein123", "letmein1234", "welcome123", "welcome1234", "welcome12345", "changeme123", "changeme12", "changemenow", "adminadmin", "admin12345", "admin123456", "administrator", "administrator1",
  "superman123", "football123", "baseball123", "trustno1234", "monkey1234", "dragon1234", "sunshine123", "princess123", "starwars123", "whatever123", "internet123", "computer123",
  "typstcollab", "typst-collab", "typstcollab1", "typst12345", "collaborate", "abcdefghij", "abcdefg123", "abc1234567", "abcd123456", "a1b2c3d4e5",
]);

export type PasswordProblem = { code: "too_short" | "too_long" | "too_common" | "same_as_username" | "same_as_current"; message: string };

/** Policy: 10+ characters, no composition rules, not on the denylist, not the username. */
export function checkPassword(password: string, ctx: { username?: string; current?: string } = {}): PasswordProblem | null {
  if ([...password].length < MIN_PASSWORD_LENGTH) return { code: "too_short", message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.` };
  if (password.length > MAX_PASSWORD_LENGTH) return { code: "too_long", message: `Password must be at most ${MAX_PASSWORD_LENGTH} characters long.` };
  const lower = password.toLowerCase();
  if (COMMON.has(lower) || /^(.)\1+$/.test(password)) return { code: "too_common", message: "That password is too common. Choose a less guessable one." };
  if (ctx.username && lower === ctx.username.toLowerCase()) return { code: "same_as_username", message: "Password must not be your username." };
  if (ctx.current !== undefined && password === ctx.current) return { code: "same_as_current", message: "Choose a password different from the current one." };
  return null;
}

export class Passwords {
  private dummy: Promise<string> | undefined;
  constructor(private cost: AuthConfig["hashCost"]) {}

  hash(password: string): Promise<string> {
    return Bun.password.hash(password, { algorithm: "argon2id", memoryCost: this.cost.memoryCost, timeCost: this.cost.timeCost });
  }

  verify(password: string, hash: string): Promise<boolean> {
    return Bun.password.verify(password, hash).catch(() => false);
  }

  /** Burn the same time as a real verification (unknown user): the failure path must not reveal whether the account exists. */
  async verifyDummy(password: string): Promise<false> {
    this.dummy ??= this.hash(crypto.randomUUID());
    await this.verify(password, await this.dummy);
    return false;
  }
}
