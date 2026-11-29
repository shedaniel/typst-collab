import { describe, expect, it } from "vitest";
import { neededPackFonts, groupFamilies, type PackFont } from "./fontPack";

const f = (family: string, size = 100_000, extra: Partial<PackFont> = {}): PackFont => ({ family, file: `${family}.otf`, size, url: `/${family}`, ...extra });
const pack = [f("New Computer Modern"), f("New Computer Modern Sans"), f("Inter"), f("Noto Sans CJK SC", 17_000_000, { cjk: true }), f("Noto Color Emoji", 10_000_000), f("Huge Serif", 5_000_000)];
const names = (src: string[]) => neededPackFonts(pack, src).map((x) => x.family);

describe("neededPackFonts", () => {
  it("always loads Typst's default families", () => {
    expect(names(["plain text"])).toEqual(["New Computer Modern"]);
  });
  it("loads a family when the source names it, case-insensitively", () => {
    expect(names(['#set text(font: "new computer modern sans")'])).toContain("New Computer Modern Sans");
    expect(names(['#text(font: "Inter")[x]'])).toContain("Inter");
  });
  it("loads CJK and emoji fonts only when the text needs them", () => {
    expect(names(["hello"])).not.toContain("Noto Sans CJK SC");
    expect(names(["你好"])).toContain("Noto Sans CJK SC");
    expect(names(["party 🎉"])).toContain("Noto Color Emoji");
  });
  it("does not load big families nobody asked for", () => {
    expect(names(["hello"])).not.toContain("Huge Serif");
  });
});

describe("groupFamilies", () => {
  it("collects styles per family, sorted", () => {
    const g = groupFamilies([{ family: "B", style: "italic" }, { family: "A", style: "normal" }, { family: "B", style: "normal" }], "pack");
    expect(g.map((x) => x.family)).toEqual(["A", "B"]);
    expect(g[1]!.styles).toEqual(["italic", "normal"]);
  });
});
