import { describe, expect, it } from "vitest";
import { compileTypst, hasTypst } from "~/testing/typstCli";
import { CATEGORIES, TEMPLATES, allItems, buildCases, buildMatrix, searchItems, templateToSource } from "./catalog";

/** Compiles one line per entry; returns the entries whose line produced a diagnostic (errors or warnings). */
function failing(lines: string[], names: string[]): string[] {
  const res = compileTypst(`#set page(width: 20cm, height: auto)\n${lines.join("\n\n")}\n`);
  const bad = new Set<string>();
  for (const d of res.diagnostics) {
    const idx = Math.floor((d.line - 2) / 2);
    bad.add(`${names[idx] ?? `line ${d.line}`}: ${d.message}`);
  }
  if (!res.ok && !bad.size) bad.add(res.raw);
  return [...bad];
}

describe("catalog data", () => {
  const items = allItems();
  it("is large, unique and categorised", () => {
    expect(items.filter((i) => i.kind === "sym").length).toBeGreaterThan(1000);
    expect(items.filter((i) => i.kind === "emoji").length).toBeGreaterThan(1000);
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    const cats = new Set(CATEGORIES.map((c) => c.id));
    for (const i of items) expect(cats.has(i.category)).toBe(true);
    for (const c of CATEGORIES) expect(items.some((i) => i.category === c.id)).toBe(true);
  });
  it("search ranks exact names, LaTeX aliases and glyphs", () => {
    expect(searchItems("alpha")[0]?.name).toBe("alpha");
    expect(searchItems("\\leq")[0]?.code).toBe("sym.lt.eq");
    expect(searchItems("→")[0]?.name).toBe("arrow.r");
    expect(searchItems("frac")[0]?.name).toBe("Fraction");
    expect(searchItems("smile").some((i) => i.kind === "emoji")).toBe(true);
  });
  it("builders", () => {
    expect(buildMatrix(2, 2, "[")).toBe('mat(\n  delim: "[", ${a_11}, ${a_12};\n  ${a_21}, ${a_22},\n)');
    expect(buildCases(2)).toContain('&"otherwise"');
  });
});

describe.skipIf(!hasTypst)("every entry compiles with the pinned Typst", () => {
  const items = allItems();
  it("symbols in math, and their markup form", () => {
    const syms = items.filter((i) => i.kind !== "template");
    expect(failing(syms.map((i) => `$${i.math}$`), syms.map((i) => i.name))).toEqual([]);
    expect(failing(syms.map((i) => i.markup), syms.map((i) => i.name))).toEqual([]);
  }, 60_000);
  it("symbols render the character the table claims", () => {
    const syms = items.filter((i) => i.kind !== "template");
    expect(failing(syms.map((i) => `#assert.eq(str(${i.code}), ${JSON.stringify(i.char)})`), syms.map((i) => i.name))).toEqual([]);
  }, 60_000);
  it("templates in math and in markup, and the builders", () => {
    const math = TEMPLATES.map((t) => (t.math.startsWith("#") ? templateToSource(t.markup) : `$ ${templateToSource(t.math)} $`));
    expect(failing(math, TEMPLATES.map((t) => t.name))).toEqual([]);
    expect(failing(TEMPLATES.map((t) => templateToSource(t.markup)), TEMPLATES.map((t) => t.name))).toEqual([]);
    const built = (["(", "[", "{", "|", "||", "none"] as const).map((d) => `$ ${templateToSource(buildMatrix(3, 2, d))} $`);
    built.push(`$ ${templateToSource(buildCases(3))} $`, `$ ${templateToSource(buildCases(2, true))} $`, `$ ${templateToSource(buildMatrix(1, 4, "["))} $`);
    expect(failing(built, built)).toEqual([]);
  }, 60_000);
});
