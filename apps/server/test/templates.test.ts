import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadTemplates } from "../src/core/templates";

const bin = process.env.TYPST_BIN || "typst";
const hasTypst = Bun.which(bin) !== null;
const templates = loadTemplates();

describe("built-in templates", () => {
  test("ship the expected starters with valid metadata", () => {
    expect(templates.size).toBeGreaterThanOrEqual(6);
    for (const id of ["blank", "article", "report", "cv", "letter", "slides"]) expect(templates.has(id)).toBe(true);
    for (const t of templates.values()) {
      expect(t.summary.name && t.summary.description && t.summary.category).toBeTruthy();
      expect(t.files[t.mainFile]).toBeTruthy();
    }
  });

  (hasTypst ? test.each([...templates.keys()]) : test.skip.each([...templates.keys()]))("%s compiles with the typst CLI", async (id) => {
    const t = templates.get(id)!;
    const dir = mkdtempSync(join(tmpdir(), "tpl-"));
    try {
      for (const [p, content] of Object.entries(t.files)) {
        mkdirSync(dirname(join(dir, p)), { recursive: true });
        writeFileSync(join(dir, p), content);
      }
      const proc = Bun.spawn([bin, "compile", "--root", dir, join(dir, t.mainFile), join(dir, "out.pdf")], { stderr: "pipe", stdout: "pipe" });
      const err = await new Response(proc.stderr).text();
      expect({ exit: await proc.exited, err }).toEqual({ exit: 0, err: "" }); // also no warnings
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
