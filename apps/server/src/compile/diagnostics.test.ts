import { describe, expect, test } from "bun:test";
import { parseDiagnostics } from "./diagnostics";

describe("parseDiagnostics", () => {
  test("single-line error with columns and range (0-based header)", () => {
    const [d, ...rest] = parseDiagnostics(`error: unknown variable: unknown
  ┌─ main.typ:4:1
  │
4 │ #unknown(3)
  │  ^^^^^^^

`);
    expect(rest).toEqual([]);
    expect(d).toEqual({ file: "main.typ", line: 4, column: 2, endLine: 4, endColumn: 9, severity: "error", message: "unknown variable: unknown" });
  });

  test("column base is detected from the caret line (1-based header)", () => {
    const [d] = parseDiagnostics(`error: x
  ┌─ a.typ:1:2
  │
1 │ #unknown(3)
  │  ^^^^^^^
`);
    expect(d).toMatchObject({ column: 2, endColumn: 9 });
  });

  test("hints, warnings, trace and ignored progress lines", () => {
    const out = parseDiagnostics(`downloading @preview/cetz:0.3.4

  0 B /  75.1 KiB (  0 %), 751.0 KiB/s, ETA: 0 s\r 39.4 KiB /  75.1 KiB ( 53 %)
warning: content labelled multiple times
  ┌─ m.typ:1:6
  │
1 │ @fig1 and #label("a")
  │       ^^^
  │
  = hint: only the last label is used, the rest are ignored

error: cannot add integer and string
  ┌─ lib.typ:2:11
  │
2 │ #let g() = 1 + "a"
  │            ^^^^^^^

  while calling \`g\` at lib.typ:3:1
    g()
  while importing \`lib.typ\` at main.typ:1:1
    import "lib.typ": foo
`);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ severity: "warning", file: "m.typ", hints: ["only the last label is used, the rest are ignored"] });
    expect(out[1]!.hints).toEqual(["while calling `g` at lib.typ:3:1", "while importing `lib.typ` at main.typ:1:1"]);
  });

  test("multi-line spans have no end position; package paths survive; non-ASCII skips range", () => {
    const [multi, pkg, uni] = parseDiagnostics(`error: cannot add integer and string
  ┌─ m.typ:6:2
  │  
6 │ ╭   1 +
7 │ │   "b"
  │ ╰─────^

error: assertion failed
   ┌─ @preview/cetz:0.3.4/src/coordinate.typ:71:2
   │  
71 │ ╭   assert(name in ctx.nodes,
72 │ │     message: "x")
   │ ╰────────────────^

error: unknown variable: unknown
  ┌─ m.typ:1:7
  │
1 │ 日本語😀é #unknown
  │            ^^^^^^^
`);
    expect(multi).toMatchObject({ file: "m.typ", line: 6, column: 3 });
    expect(multi!.endColumn).toBeUndefined();
    expect(pkg).toMatchObject({ file: "@preview/cetz:0.3.4/src/coordinate.typ", line: 71 });
    expect(uni).toMatchObject({ line: 1, column: 8 });
    expect(uni!.endColumn).toBeUndefined();
  });

  test("diagnostics without a location", () => {
    expect(parseDiagnostics("error: failed to load fonts\n")).toEqual([
      { file: null, line: 1, column: 1, severity: "error", message: "failed to load fonts" },
    ]);
  });
});
