import { describe, expect, it } from "vitest";
import { ApiError } from "~/lib/api";
import { defaultPruneForm, parsePrune, pruneSummary, versionDeleteError } from "./prune";
import { shouldReconnect } from "~/features/collab/session";

const NOW = 10_000_000_000;
describe("deleting a version: the 409 cases in words", () => {
  const conflict = new ApiError(409, "conflict", "server words");
  it("a version younger than a minute", () => expect(versionDeleteError(conflict, { kind: "auto", createdAt: NOW - 20_000 }, NOW)).toMatch(/less than a minute old.*Try again in a minute/));
  it("an agent's restore point younger than seven days", () => expect(versionDeleteError(conflict, { kind: "agent", createdAt: NOW - 3 * 86_400_000 }, NOW)).toMatch(/AI agent’s restore point.*7 days/));
  it("an agent baseline older than a week is not 'protected' by that rule, the server's words are shown", () => expect(versionDeleteError(conflict, { kind: "agent", createdAt: NOW - 9 * 86_400_000 }, NOW)).toMatch(/protected right now.*server words/));
  it("anything else keeps the server's message", () => expect(versionDeleteError(new ApiError(404, "not_found", "No such version"), undefined, NOW)).toBe("No such version"));
});

describe("pruning", () => {
  it("defaults keep the newest 20 and everything younger than 30 days", () => expect(defaultPruneForm()).toEqual({ keepLast: "20", olderThanDays: "30" }));
  it("parses whole numbers within the server's bounds (0..1000 versions, 0..3650 days)", () => {
    expect(parsePrune({ keepLast: " 0 ", olderThanDays: "3650" })).toEqual({ ok: true, keepLast: 0, olderThanDays: 3650 });
    for (const bad of [{ keepLast: "1001", olderThanDays: "1" }, { keepLast: "-1", olderThanDays: "1" }, { keepLast: "1.5", olderThanDays: "1" }, { keepLast: "5", olderThanDays: "3651" }, { keepLast: "", olderThanDays: "1" }, { keepLast: "5", olderThanDays: "abc" }]) expect(parsePrune(bad).ok).toBe(false);
  });
  it("a dry run says what would happen, a real run what was freed", () => {
    expect(pruneSummary({ removed: 12, kept: 20, skipped: 1, freedBytes: 0, dryRun: true })).toBe("12 versions would be removed; 20 kept, 1 protected (very recent or an agent’s restore point), freeing space that only these versions use is reported once it is done.");
    expect(pruneSummary({ removed: 1, kept: 5, skipped: 0, freedBytes: 5 * 1048576, dryRun: false })).toBe("Removed 1 version; 5 kept, freed 5.0 MB.");
    expect(pruneSummary({ removed: 3, kept: 5, skipped: 0, freedBytes: 0, dryRun: false })).toMatch(/nothing to free/);
    expect(pruneSummary({ removed: 0, kept: 5, skipped: 0, freedBytes: 0, dryRun: true })).toBe("0 versions would be removed; 5 kept.");
  });
});

describe("websocket close codes", () => {
  it("4408 (slow consumer) and ordinary closes reconnect; auth failures and caps do not", () => {
    for (const c of [1000, 1006, 1013, 4408, 4500]) expect(shouldReconnect(c)).toBe(true);
    for (const c of [4401, 4403, 4404, 4429]) expect(shouldReconnect(c)).toBe(false);
  });
});
