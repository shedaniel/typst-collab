import { describe, expect, it } from "vitest";
import { isChunkLoadError, shouldRecheckOnVisible, SNOOZE_MS, updateAvailable, type Decision } from "./decision";

const base: Decision = { current: "abc", server: "def", now: 1_000, snoozedUntil: 0, chunkFailure: false };

describe("updateAvailable", () => {
  it("shows when the server's build differs", () => expect(updateAvailable(base)).toBe(true));
  it("is quiet when the builds match", () => expect(updateAvailable({ ...base, server: "abc" })).toBe(false));
  it("is quiet when the server says nothing (dev server, no build-id.txt, request failed)", () => {
    expect(updateAvailable({ ...base, server: null })).toBe(false);
    expect(updateAvailable({ ...base, server: "" })).toBe(false);
  });
  it("does nothing in dev builds", () => {
    expect(updateAvailable({ ...base, current: "dev" })).toBe(false);
    expect(updateAvailable({ ...base, current: "dev", chunkFailure: true })).toBe(false);
  });
  it("Later hides it for 30 minutes, then it comes back", () => {
    const snoozed = { ...base, snoozedUntil: base.now + SNOOZE_MS };
    expect(updateAvailable(snoozed)).toBe(false);
    expect(updateAvailable({ ...snoozed, now: base.now + SNOOZE_MS - 1 })).toBe(false);
    expect(updateAvailable({ ...snoozed, now: base.now + SNOOZE_MS })).toBe(true);
  });
  it("a chunk failure overrides the snooze, but only when the builds really differ", () => {
    const snoozed = { ...base, snoozedUntil: base.now + SNOOZE_MS };
    expect(updateAvailable({ ...snoozed, chunkFailure: true })).toBe(true);
    expect(updateAvailable({ ...snoozed, chunkFailure: true, server: "abc" })).toBe(false);
    expect(updateAvailable({ ...snoozed, chunkFailure: true, server: null })).toBe(false);
  });
});

describe("shouldRecheckOnVisible", () => {
  it("only after more than 60 s hidden", () => {
    expect(shouldRecheckOnVisible(null, 100_000)).toBe(false);
    expect(shouldRecheckOnVisible(50_000, 100_000)).toBe(false);
    expect(shouldRecheckOnVisible(30_000, 100_000)).toBe(true);
  });
});

describe("isChunkLoadError", () => {
  it.each([
    new TypeError("Failed to fetch dynamically imported module: https://x/assets/a-1.js"),
    new TypeError("error loading dynamically imported module"),
    new TypeError("Importing a module script failed."),
    Object.assign(new Error("boom"), { name: "ChunkLoadError" }),
    new Error("Loading chunk 12 failed."),
    new Error("Unable to preload CSS for /assets/x.css"),
  ])("recognises %s", (e) => expect(isChunkLoadError(e)).toBe(true));
  it("ignores everything else", () => {
    expect(isChunkLoadError(new Error("ws.close is not a function"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError("nope")).toBe(false);
  });
});
