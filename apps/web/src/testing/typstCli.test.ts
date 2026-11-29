import { describe, expect, it } from "vitest";
import { compileTypst, hasTypst } from "./typstCli";

describe.skipIf(!hasTypst)("typst cli helper", () => {
  it("reports ok and errors with line numbers", () => {
    expect(compileTypst("= Hi\n$ alpha $").ok).toBe(true);
    const bad = compileTypst("ok\n#nonexistent()\n");
    expect(bad.ok).toBe(false);
    expect(bad.diagnostics[0]?.line).toBe(2);
  });
});
