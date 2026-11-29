import { describe, expect, it } from "vitest";
import { applyChanges, levelRangeAt, moveSection, moveSectionBySibling, nextSibling, parentOf, previousSibling, scanHeadings, sectionAt, sectionEnd, subtreeLast } from "./sections";

const DOC = `#set page(paper: "a4")

= Intro
Hello.

== Background
Some text.

= Method
Steps.

== Setup
Gear.

== Run
Go.

= End
Bye.
`;

const titles = (t: string) => scanHeadings(t).map((h) => "=".repeat(h.level) + " " + h.title);
const move = (t: string, src: number, before: number, level?: number) => {
  const r = moveSection(t, scanHeadings(t), src, before, level);
  return r ? applyChanges(t, r.changes) : null;
};

describe("scanHeadings", () => {
  it("finds headings with levels, titles and lines", () => {
    const hs = scanHeadings(DOC);
    expect(titles(DOC)).toEqual(["= Intro", "== Background", "= Method", "== Setup", "== Run", "= End"]);
    expect(hs[0]!.line).toBe(2);
    expect(DOC.slice(hs[0]!.from, hs[0]!.lineEnd)).toBe("= Intro");
  });
  it("ignores raw blocks, comments, and things that are not headings", () => {
    const t = "= A\n```typ\n= not a heading\n```\n/* = nope\n= nope */\n// = nope\n==not\na = b\n  == Indented <lbl>\n=\n";
    expect(titles(t)).toEqual(["= A", "== Indented", "= "]);
  });
  it("handles CRLF", () => {
    const t = "= A\r\ntext\r\n\r\n= B\r\n";
    const hs = scanHeadings(t);
    expect(hs.map((h) => h.title)).toEqual(["A", "B"]);
    expect(t.slice(hs[0]!.from, hs[0]!.lineEnd)).toBe("= A");
  });
});

describe("tree helpers", () => {
  const hs = scanHeadings(DOC);
  it("section extents and relations", () => {
    expect(DOC.slice(hs[0]!.from, sectionEnd(DOC, hs, 0))).toBe("= Intro\nHello.\n\n== Background\nSome text.\n\n");
    expect(sectionEnd(DOC, hs, 5)).toBe(DOC.length);
    expect(subtreeLast(hs, 2)).toBe(4);
    expect(parentOf(hs, 4)).toBe(2);
    expect(previousSibling(hs, 4)).toBe(3);
    expect(previousSibling(hs, 3)).toBe(-1);
    expect(nextSibling(hs, 0)).toBe(2);
    expect(nextSibling(hs, 5)).toBe(-1);
  });
  it("sectionAt", () => {
    expect(sectionAt(hs, 0)).toBe(-1);
    expect(sectionAt(hs, DOC.indexOf("Steps"))).toBe(2);
    expect(sectionAt(hs, DOC.indexOf("Gear"))).toBe(3);
    expect(sectionAt(hs, DOC.length)).toBe(5);
  });
  it("level range at a drop position", () => {
    expect(levelRangeAt(hs, 5, 2)).toEqual({ min: 1, max: 3 }); // after Background (level 2)
    expect(levelRangeAt(hs, 2, 0)).toEqual({ min: 1, max: 1 });
    expect(levelRangeAt(hs, 1, 2)).toEqual({ min: 1, max: 2 }); // skipping its own subtree: prev is Intro
  });
});

describe("moveSection", () => {
  it("moves a top-level section with its sub-sections before another", () => {
    const out = move(DOC, 2, 0)!;
    expect(titles(out)).toEqual(["= Method", "== Setup", "== Run", "= Intro", "== Background", "= End"]);
    expect(out).toBe(`#set page(paper: "a4")

= Method
Steps.

== Setup
Gear.

== Run
Go.

= Intro
Hello.

== Background
Some text.

= End
Bye.
`);
  });

  it("moves the last section up and keeps the file ending tidy", () => {
    const out = move(DOC, 5, 2)!;
    expect(out).toBe(`#set page(paper: "a4")

= Intro
Hello.

== Background
Some text.

= End
Bye.

= Method
Steps.

== Setup
Gear.

== Run
Go.
`);
  });

  it("moves a section to the end of the file", () => {
    const out = move(DOC, 0, 6)!;
    expect(out.endsWith("= End\nBye.\n\n= Intro\nHello.\n\n== Background\nSome text.\n")).toBe(true);
    expect(out.startsWith(`#set page(paper: "a4")\n\n= Method`)).toBe(true);
    expect(out).not.toMatch(/\n\n\n/);
  });

  it("works without a trailing newline", () => {
    const t = "= A\na\n\n= B\nb";
    expect(move(t, 1, 0)).toBe("= B\nb\n\n= A\na");
    expect(move(t, 0, 2)).toBe("= B\nb\n\n= A\na");
  });

  it("respects files without blank lines between sections", () => {
    const t = "= A\na\n= B\nb\n= C\nc\n";
    expect(move(t, 2, 0)).toBe("= C\nc\n= A\na\n= B\nb\n");
    expect(move(t, 0, 3)).toBe("= B\nb\n= C\nc\n= A\na\n");
  });

  it("demotes a section (and its children) into a sibling", () => {
    const out = move(DOC, 5, 5 /* adjacent: in place */, 2)!;
    expect(titles(out)).toEqual(["= Intro", "== Background", "= Method", "== Setup", "== Run", "== End"]);
    const out2 = move(DOC, 0, 5, 2)!; // Intro + Background become children of Method, just before End
    expect(titles(out2)).toEqual(["= Method", "== Setup", "== Run", "== Intro", "=== Background", "= End"]);
  });

  it("promotes a sub-section to top level", () => {
    const out = move(DOC, 4, 5, 1)!;
    expect(titles(out)).toEqual(["= Intro", "== Background", "= Method", "== Setup", "= Run", "= End"]);
    expect(out).toContain("= Run\nGo.\n\n= End");
  });

  it("never goes above level 1 for children", () => {
    const t = "== A\n=== A1\n\n= B\n";
    const out = move(t, 0, 2, 1)!;
    expect(titles(out)).toEqual(["= A", "== A1", "= B"]);
  });

  it("refuses moves into its own subtree and no-ops", () => {
    const hs = scanHeadings(DOC);
    expect(moveSection(DOC, hs, 2, 3)).toBeNull();
    expect(moveSection(DOC, hs, 2, 4)).toBeNull();
    expect(moveSection(DOC, hs, 2, 2)).toBeNull();
    expect(moveSection(DOC, hs, 2, 5)).toBeNull();
  });

  it("returns where the heading lands in the new text", () => {
    for (const [src, before] of [[2, 0], [5, 0], [0, 6], [3, 5], [4, 3], [1, 6]] as const) {
      const hs = scanHeadings(DOC);
      const r = moveSection(DOC, hs, src, before)!;
      const out = applyChanges(DOC, r.changes);
      expect(out.slice(r.newFrom).startsWith(DOC.slice(hs[src]!.from, hs[src]!.lineEnd))).toBe(true);
      expect(out).not.toMatch(/\n\n\n/);
      expect(out.endsWith("Bye.\n") || out.endsWith(".\n")).toBe(true);
      expect(out.length).toBe(DOC.length); // just a reorder
    }
  });

  it("keeps CRLF line endings", () => {
    const t = "= A\r\na\r\n\r\n= B\r\nb\r\n";
    expect(move(t, 1, 0)).toBe("= B\r\nb\r\n\r\n= A\r\na\r\n");
  });

  it("keeps headings inside raw blocks out of the way", () => {
    const t = "= A\n```\n= fake\n```\n\n= B\nb\n";
    expect(move(t, 1, 0)).toBe("= B\nb\n\n= A\n```\n= fake\n```\n");
  });

  it("changes are sorted and non-overlapping (one transaction)", () => {
    const r = moveSection(DOC, scanHeadings(DOC), 5, 0)!;
    expect(r.changes.length).toBe(2);
    expect(r.changes[0]!.to).toBeLessThanOrEqual(r.changes[1]!.from);
  });
});

describe("moveSectionBySibling", () => {
  it("swaps with siblings and stops at the edges", () => {
    const hs = scanHeadings(DOC);
    expect(titles(applyChanges(DOC, moveSectionBySibling(DOC, hs, 2, -1)!.changes))).toEqual(["= Method", "== Setup", "== Run", "= Intro", "== Background", "= End"]);
    expect(titles(applyChanges(DOC, moveSectionBySibling(DOC, hs, 2, 1)!.changes))).toEqual(["= Intro", "== Background", "= End", "= Method", "== Setup", "== Run"]);
    expect(titles(applyChanges(DOC, moveSectionBySibling(DOC, hs, 4, -1)!.changes))).toEqual(["= Intro", "== Background", "= Method", "== Run", "== Setup", "= End"]);
    expect(moveSectionBySibling(DOC, hs, 0, -1)).toBeNull();
    expect(moveSectionBySibling(DOC, hs, 5, 1)).toBeNull();
    expect(moveSectionBySibling(DOC, hs, 4, 1)).toBeNull();
  });
});
