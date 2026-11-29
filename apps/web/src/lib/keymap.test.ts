import { beforeEach, describe, expect, it } from "vitest";
import { ACTIONS, conflictsFor, isReserved, keyOf, useKeymap } from "./keymap";

beforeEach(() => useKeymap.getState().resetAll());

describe("shortcut registry", () => {
  it("has a unique default binding per action", () => {
    const seen = new Map<string, string>();
    for (const a of ACTIONS) {
      expect(seen.has(a.default), `${a.id} duplicates ${seen.get(a.default)}`).toBe(false);
      seen.set(a.default, a.id);
    }
  });
  it("never defaults to a browser-reserved combination", () => {
    for (const a of ACTIONS) expect(isReserved(a.default), a.id).toBe(false);
  });
  it("flags reserved combos", () => {
    for (const k of ["Mod-w", "Mod-t", "Mod-n", "Mod-Shift-t", "Ctrl-Tab", "Mod-1", "Mod-9"]) expect(isReserved(k)).toBe(true);
    expect(isReserved("Alt-w")).toBe(false);
  });
  it("detects conflicts with the current bindings and ignores the action itself", () => {
    expect(conflictsFor("Mod-p").map((a) => a.id)).toEqual(["palette.files"]);
    expect(conflictsFor("Mod-p", "palette.files")).toEqual([]);
  });
  it("applies overrides and resets them", () => {
    useKeymap.getState().set("write.bold", "Alt-b");
    expect(keyOf("write.bold")).toBe("Alt-b");
    expect(conflictsFor("Mod-b")).toEqual([]);
    useKeymap.getState().reset("write.bold");
    expect(keyOf("write.bold")).toBe("Mod-b");
  });
});
