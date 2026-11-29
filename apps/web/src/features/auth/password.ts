/** Client-side password guidance. The server is the authority (min 10, a common-password list); this only helps people choose. */
export const MIN_PASSWORD = 10;

export interface Strength { score: 0 | 1 | 2 | 3 | 4; label: string; tone: "bad" | "weak" | "ok" | "good" | "strong" }

const COMMON = ["password", "123456", "qwerty", "letmein", "welcome", "admin", "iloveyou", "changeme", "typst", "collab"];

export function passwordStrength(pw: string, username = ""): Strength {
  if (!pw) return { score: 0, label: "", tone: "bad" };
  const lower = pw.toLowerCase();
  if (pw.length < MIN_PASSWORD) return { score: 1, label: `${MIN_PASSWORD - pw.length} more character${MIN_PASSWORD - pw.length === 1 ? "" : "s"} needed`, tone: "bad" };
  if (username && lower.includes(username.toLowerCase()) && username.length >= 3) return { score: 1, label: "Contains your username", tone: "weak" };
  if (COMMON.some((c) => lower === c || (c.length >= 6 && lower.includes(c) && pw.length < 14))) return { score: 1, label: "Too common", tone: "weak" };
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  const unique = new Set(pw).size;
  let score = 2;
  if (pw.length >= 14 || (pw.length >= 12 && kinds >= 3)) score = 3;
  if ((pw.length >= 18 && unique >= 10) || (pw.length >= 14 && kinds >= 3 && unique >= 10)) score = 4;
  if (unique < 5) score = Math.min(score, 1);
  return score === 1 ? { score: 1, label: "Repeats too much", tone: "weak" }
    : score === 2 ? { score: 2, label: "Acceptable. A longer phrase is stronger", tone: "ok" }
    : score === 3 ? { score: 3, label: "Good", tone: "good" } : { score: 4, label: "Strong", tone: "strong" };
}

/** Why a new password is rejected before asking the server (null = fine). */
export function passwordProblem(next: string, confirm: string, current = ""): string | null {
  if (next.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (next === current) return "The new password must differ from the current one.";
  if (confirm !== next) return "The two passwords do not match.";
  return null;
}

/** Server `weak_password` reasons in words. */
export const WEAK_REASONS: Record<string, string> = {
  too_short: `Use at least ${MIN_PASSWORD} characters.`,
  too_long: "That password is too long.",
  too_common: "That password is too common. Pick something less guessable.",
  same_as_username: "The password cannot be your username.",
  same_as_current: "The new password must differ from the current one.",
};
