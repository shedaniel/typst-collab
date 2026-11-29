import { describe, expect, test } from "vitest";
import { fitPage, presentKey } from "./keys";

const k = (key: string, mods: Partial<{ shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) => ({ key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...mods });

describe("presentKey", () => {
  test("navigation", () => {
    for (const key of ["ArrowRight", "PageDown", " ", "n"]) expect(presentKey(k(key), "").action).toBe("next");
    for (const key of ["ArrowLeft", "PageUp", "Backspace"]) expect(presentKey(k(key), "").action).toBe("prev");
    expect(presentKey(k(" ", { shiftKey: true }), "").action).toBe("prev");
    expect(presentKey(k("Home"), "").action).toBe("first");
  });
  test("screens, laser, exit; modifiers are left to the browser", () => {
    expect(presentKey(k("B", { shiftKey: true }), "").action).toBe("black");
    expect(presentKey(k("w"), "").action).toBe("white");
    expect(presentKey(k("l"), "").action).toBe("laser");
    expect(presentKey(k("Escape"), "").action).toBe("exit");
    expect(presentKey(k("r", { metaKey: true }), "").action).toBeNull();
  });
  test("typing a number and Enter jumps", () => {
    let s = presentKey(k("1"), "");
    s = presentKey(k("2"), s.typed);
    expect(s).toEqual({ action: null, typed: "12" });
    expect(presentKey(k("Enter"), s.typed).action).toEqual({ go: 12 });
    expect(presentKey(k("Enter"), "").action).toBe("next");
  });
});

describe("fitPage", () => {
  test("16:9 slide on a 16:10 screen is width-bound; A4 is height-bound", () => {
    expect(fitPage({ w: 1600, h: 900 }, { w: 1440, h: 900 })).toMatchObject({ w: 1440, h: 810 });
    expect(fitPage({ w: 595, h: 842 }, { w: 1440, h: 900 }).h).toBe(900);
  });
});
