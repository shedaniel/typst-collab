import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { getAuthors, getFiles } from "@typst-collab/shared";
import { authorResolver, computeRuns } from "../authorship/attribution";
import { countSource, DEFAULT_COUNT_OPTIONS, wordSpans, type CountOptions } from "./count";
import { aggregateShares, foldOthers, formatShare, UNKNOWN_AUTHOR, wordsByClient, wordsByClientOf } from "./shares";

const opts = DEFAULT_COUNT_OPTIONS;
const sync = (a: Y.Doc, b: Y.Doc) => { Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))); Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))); };
const sum = (r: Record<number, number>) => Object.values(r).reduce((a, b) => a + b, 0);

describe("wordSpans", () => {
  const samples: [string, string, Partial<CountOptions>][] = [
    [`#set text(size: 11pt)\n= Intro heading\nHello brave new world. <lbl> @ref // a comment of five words\n#let x = "not counted words"\n`, "main.typ", {}],
    ["plain // note here\n`code word`\n$ x + y $\n", "a.typ", {}],
    ["plain // note here\n`code word`\n$ x + y $\n", "a.typ", { comments: true, raw: true, math: true }],
    ["你好世界 mixed with english words 日本語", "a.typ", {}],
    ["你好世界 mixed with english words 日本語", "a.typ", { cjk: false }],
    ["some notes here", "notes.md", {}],
    ["@book{a, title={x}}", "refs.bib", {}],
    ["/* block comment with words */ text after /* x */", "a.typ", { comments: true }],
  ];
  it.each(samples)("finds exactly the words countSource counts: %j", (src, path, o) => {
    const full = { ...opts, ...o };
    const spans = wordSpans(src, path, full);
    expect(spans.length).toBe(countSource(src, path, full).words);
    for (const s of spans) expect(s.to).toBeGreaterThan(s.from);
    expect(spans.map((s) => s.from)).toEqual([...spans.map((s) => s.from)].sort((a, b) => a - b));
  });
  it("counts CJK per character as separate spans", () => {
    const t = "你好 hi";
    expect(wordSpans(t, "a.typ", opts).map((s) => t.slice(s.from, s.to))).toEqual(["你", "好", "hi"]);
    expect(wordSpans("你好 hi", "a.typ", { ...opts, cjk: false }).map((s) => "你好 hi".slice(s.from, s.to))).toEqual(["你好", "hi"]);
  });
});

describe("wordsByClient (majority of characters)", () => {
  const runs = (parts: [number, number][]) => { let p = 0; return parts.map(([len, client]) => ({ from: p, to: (p += len), client })); };
  it("gives a word to whoever wrote most of its characters, first character wins a tie", () => {
    // "alpha beta gamma": ann wrote "alpha b", bob "eta gamma" -> "beta": ann 1 char, bob 3 -> bob. tie "ab|cd": first char
    const r = runs([[7, 1], [9, 2]]);
    expect(wordsByClient("alpha beta gamma", r, "a.typ", opts)).toEqual({ 1: 1, 2: 2 });
    expect(wordsByClient("abcd", runs([[2, 5], [2, 6]]), "a.typ", opts)).toEqual({ 5: 1 });
  });
  it("counts a word edited by two people once", () => {
    const r = runs([[3, 1], [2, 2], [3, 1]]);
    const out = wordsByClient("abcdefgh other", [...r, { from: 8, to: 14, client: 1 }], "a.typ", opts);
    expect(sum(out)).toBe(2);
  });
  it("puts text with no attribution under client -1", () => {
    expect(wordsByClient("one two", [], "a.typ", opts)).toEqual({ [-1]: 2 });
  });
  it("applies the exclusions: comments and code are not attributed, and the totals equal the plain count", () => {
    const text = "= Title words\nprose here // comment words\n#let x = 1\n";
    const doc = new Y.Doc(); const t = doc.getText("t"); t.insert(0, text);
    const out = wordsByClientOf(t, "a.typ", opts);
    expect(sum(out)).toBe(countSource(text, "a.typ", opts).words);
    expect(sum(wordsByClientOf(t, "a.typ", { ...opts, comments: true }))).toBe(countSource(text, "a.typ", { ...opts, comments: true }).words);
  });
  it("two authors in one file: per-client words add up to the file's count", () => {
    const server = new Y.Doc(); getFiles(server).set("main.typ", new Y.Text("Server words here. "));
    const a = new Y.Doc(), b = new Y.Doc(); sync(server, a); sync(server, b);
    getFiles(a).get("main.typ")!.insert(19, "Ann wrote five words right here. ");
    sync(a, b);
    getFiles(b).get("main.typ")!.insert(getFiles(b).get("main.typ")!.length, "Bob adds three words.");
    sync(a, b);
    const t = getFiles(a).get("main.typ")!;
    const per = wordsByClientOf(t, "main.typ", opts);
    expect(sum(per)).toBe(countSource(t.toString(), "main.typ", opts).words);
    expect(per[a.clientID]).toBe(6);
    expect(per[b.clientID]).toBe(4);
    expect(per[server.clientID]).toBe(3);
  });
  it("counts CJK per character for the author who wrote them", () => {
    const text = "你好世界 ok";
    expect(wordsByClient(text, [{ from: 0, to: 4, client: 1 }, { from: 4, to: 8, client: 2 }], "a.typ", opts)).toEqual({ 1: 4, 2: 1 });
  });
});

describe("aggregateShares", () => {
  it("merges sessions of one author id, resolves current colours, agents and legacy/unknown entries", () => {
    const doc = new Y.Doc();
    getAuthors(doc).set("1", { id: "h:ann", name: "Ann", icon: "fox", color: "#111111", kind: "human", at: 1 });
    getAuthors(doc).set("2", { id: "h:ann", name: "Ann B", icon: "fox", color: "#222222", kind: "human", at: 9 }); // renamed and recoloured later
    getAuthors(doc).set("3", { id: "agent:claude", name: "claude (agent)", icon: "robot", color: "#333333", kind: "agent" });
    const resolve = authorResolver(doc, null);
    const { total, rows } = aggregateShares([{ 1: 30, 2: 10, 3: 50 }, { 99: 5, [-1]: 5 }], resolve);
    expect(total).toBe(100);
    expect(rows.map((r) => [r.author.name, r.words, Math.round(r.share * 100)])).toEqual([
      ["claude (agent)", 50, 50], ["Ann B", 40, 40], ["Server / agent", 5, 5], ["Unknown", 5, 5],
    ]);
    expect(rows.find((r) => r.key === "h:ann")!.author.color).toBe("#222222");
    expect(rows.find((r) => r.key === UNKNOWN_AUTHOR.key)).toBeTruthy();
  });
  it("an empty project has no rows; a single author is 100%", () => {
    const doc = new Y.Doc();
    expect(aggregateShares([], authorResolver(doc, null))).toEqual({ total: 0, rows: [] });
    getAuthors(doc).set("1", { id: "h:solo", name: "Solo", icon: "fox", color: "#111111", kind: "human" });
    const one = aggregateShares([{ 1: 12 }], authorResolver(doc, null));
    expect(one.rows).toHaveLength(1);
    expect(one.rows[0]!.share).toBe(1);
  });
  it("formats shares and folds many authors into 'others'", () => {
    expect(formatShare(0.004)).toBe("<1%"); expect(formatShare(0.4)).toBe("40%"); expect(formatShare(1)).toBe("100%");
    const rows = Array.from({ length: 9 }, (_, i) => ({ key: String(i), author: { key: String(i), name: `A${i}`, color: "#000", kind: "human" as const }, words: 9 - i, share: 0.1 }));
    expect(foldOthers(rows)).toMatchObject({ top: expect.any(Array), others: expect.any(Array) });
    expect(foldOthers(rows).top).toHaveLength(5);
    expect(foldOthers(rows).others).toHaveLength(4);
    expect(foldOthers(rows.slice(0, 6)).others).toHaveLength(0); // 6 rows: no point folding one
  });
  it("computeRuns on a live doc works with majority attribution end to end", () => {
    const doc = new Y.Doc(); const t = doc.getText("t"); t.insert(0, "two words");
    expect(computeRuns(t).length).toBeGreaterThan(0);
  });
});
