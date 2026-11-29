import { describe, expect, it } from "vitest";
import type { ActivityEvent } from "@typst-collab/shared";
import { dayLabel, describe as sentence, filterEvents, groupByDay, upsert } from "./model";

const ev = (id: string, at: number, extra: Partial<ActivityEvent> = {}): ActivityEvent => ({ id, projectId: "p", at, kind: "edit", actor: null, ...extra });
const NOW = new Date(2026, 10, 29, 15, 0).getTime();
const H = 3_600_000;

describe("upsert", () => {
  it("replaces events with the same id (aggregated edits) and keeps newest first", () => {
    let list = upsert([], [ev("a", 1), ev("b", 3)]);
    list = upsert(list, [ev("a", 5, { detail: "+20 −1 chars" }), ev("c", 2)]);
    expect(list.map((e) => e.id)).toEqual(["a", "b", "c"]);
    expect(list[0]!.detail).toBe("+20 −1 chars");
    expect(upsert(list, [])).toBe(list);
  });
});

describe("grouping", () => {
  it("groups by local day with Today / Yesterday labels", () => {
    const groups = groupByDay([ev("1", NOW - H), ev("2", NOW - 2 * H), ev("3", NOW - 24 * H), ev("4", NOW - 72 * H)], NOW);
    expect(groups.map((g) => [g.day, g.events.length])).toEqual([["Today", 2], ["Yesterday", 1], [dayLabel(NOW - 72 * H, NOW), 1]]);
  });
});

describe("filters and sentences", () => {
  const agent = { name: "Claude (agent)", icon: "robot", color: "#000", kind: "agent" as const };
  const list = [ev("e", 3), ev("s", 2, { kind: "agent-session", actor: agent, versionId: "v" }), ev("c", 1, { kind: "comment", detail: "commented: “hi”", path: "a.typ" })];
  it("filters people / agents and kinds", () => {
    expect(filterEvents(list, "agents", new Set()).map((e) => e.id)).toEqual(["s"]);
    expect(filterEvents(list, "people", new Set(["comments"])).map((e) => e.id)).toEqual(["c"]);
  });
  it("describes events readably", () => {
    expect(sentence(ev("x", 0, { path: "chapters/intro.typ", detail: "+120 −8 chars" }))).toEqual({ verb: "edited", object: "chapters/intro.typ", extra: "+120 −8" });
    expect(sentence(ev("r", 0, { kind: "rename", path: "b.typ", detail: "renamed a.typ → b.typ" }))).toEqual({ verb: "renamed", object: "a.typ", extra: "→ b.typ" });
    expect(sentence(list[2]!)).toEqual({ verb: "commented on", object: "a.typ", extra: "“hi”" });
  });
});
