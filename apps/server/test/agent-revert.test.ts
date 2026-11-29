import { describe, expect, test } from "bun:test";
import { locateHunk, revertChanges, revertHunk } from "@typst-collab/shared";
import { lineHunks } from "../src/core/agent-changes";

const apply = (a: string, b: string) => ({ hunks: lineHunks(a, b), after: b });

describe("lineHunks", () => {
  test("line-based, 1-based, merged, with context", () => {
    const a = "l1\nl2\nl3\nl4\nl5\nl6\n";
    const b = "l1\nX\nY\nl3\nl4\nl6\nnew\n";
    expect(lineHunks(a, b)).toEqual([
      { oldStart: 2, oldText: "l2", oldLines: 1, newStart: 2, newText: "X\nY", newLines: 2, beforeContext: ["l1"], afterContext: ["l3", "l4"] },
      { oldStart: 5, oldText: "l5", oldLines: 1, newStart: 6, newText: "", newLines: 0, beforeContext: ["l3", "l4"], afterContext: ["l6", "new"] },
      { oldStart: 7, oldText: "", oldLines: 0, newStart: 7, newText: "new", newLines: 1, beforeContext: ["l4", "l6"], afterContext: [""] },
    ]);
    expect(lineHunks("same", "same")).toEqual([]);
    expect(lineHunks("", "a\nb")).toEqual([{ oldStart: 1, oldText: "", oldLines: 1, newStart: 1, newText: "a\nb", newLines: 2, beforeContext: [], afterContext: [] }]);
  });
});

describe("revertHunk / revertChanges", () => {
  const before = "title\n\npara one\npara two\n\nend\n";
  const agent = "title\n\npara ONE (agent)\npara two\nagent line\n\nend\n";
  const { hunks } = apply(before, agent);

  test("reverting on the unchanged agent result restores the original", () => {
    expect(revertChanges(agent, hunks)).toMatchObject({ text: before, skipped: [] });
  });

  test("human edits above and below survive", () => {
    const human = `human intro\n${agent.replace("end", "end, edited by a human")}human outro\n`;
    const r = revertChanges(human, hunks);
    expect(r.skipped).toEqual([]);
    expect(r.text).toBe(`human intro\n${before.replace("end", "end, edited by a human")}human outro\n`);
  });

  test("a human edit inside a hunk is a conflict; other hunks still revert", () => {
    const human = agent.replace("para ONE (agent)", "para ONE (agent, then human)");
    const r = revertChanges(human, hunks);
    expect(r.skipped.map((s) => s.reason)).toEqual(["changed"]);
    expect(r.applied).toHaveLength(1);
    expect(r.text).toBe(human.replace("agent line\n", ""));
  });

  test("pure deletions are re-inserted via context; already-reverted and ambiguous are detected", () => {
    const [del] = lineHunks("a\nb\ngone\nc\nd", "a\nb\nc\nd");
    expect(del).toMatchObject({ newText: "", newLines: 0, beforeContext: ["a", "b"], afterContext: ["c", "d"] });
    expect(locateHunk("x\na\nb\nc\nd", del!)).toEqual({ from: 6, to: 6, line: 4 });
    expect(revertHunk("x\na\nb\nc\nd", del!)).toMatchObject({ ok: true, text: "x\na\nb\ngone\nc\nd", line: 4 });
    expect(revertHunk("a\nb\ngone\nc\nd", del!)).toEqual({ ok: false, reason: "already-reverted" });
    expect(revertHunk("a\nb\nX\nc\nd", del!)).toEqual({ ok: false, reason: "changed" });
    expect(locateHunk("a\nb\nc", { oldStart: 1, oldText: "z", newStart: 1, newText: "" })).toBeNull(); // no context recorded

    const [rep] = lineHunks("k\nold\nk", "k\nnew\nk");
    expect(revertHunk("k\nold\nk", rep!)).toEqual({ ok: false, reason: "already-reverted" });
    expect(revertHunk("k reworded by a human\nold\nk", rep!)).toEqual({ ok: false, reason: "already-reverted" }); // one context side changed
    const amb = { oldStart: 5, oldText: "x", newStart: 5, newText: "dup", oldLines: 1, newLines: 1 };
    expect(revertHunk("dup\n1\n2\n3\n4\n5\n6\n7\n8\ndup", amb)).toMatchObject({ ok: true, line: 1 }); // nearest to line 5
    expect(revertHunk("1\n2\n3\ndup\n5\ndup\n7", amb)).toEqual({ ok: false, reason: "ambiguous" }); // equally near
  });

  test("several operations reverted in reverse order", () => {
    const v0 = "a\nb\nc\n";
    const v1 = "a\nB\nc\n";
    const v2 = "a\nB\nB2\nc\n";
    const ops = [...lineHunks(v0, v1), ...lineHunks(v1, v2)];
    expect(revertChanges(v2, ops).text).toBe(v0);
  });
});
