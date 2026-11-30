import { describe, expect, test } from "vitest";
import { firstChunk, lineColumn, locateSentences, prepareText } from "./prepare";

const slice = (src: string, s: { from: number; to: number } | null) => (s ? src.slice(s.from, s.to) : null);

describe("prepareText: Typst", () => {
  const src = [
    `#set page(width: 10cm)`,
    `#let name = "Not prose"`,
    `= Intro to *things*`,
    ``,
    `Hello *bold* world, see @ref and #link("http://x.y")[a link text]. Math $x^2$ more -- fine.`,
    `This line is soft-`,
    `wrapped here, and #emph[keeps going] after.`,
    `// a comment with words`,
    `- item one`,
    `- item _two_ here`,
    ``,
    "Second para with `raw code` and \"quotes\" ok, don't you think?",
    `#show: it => [kept inside #it content]`,
  ].join("\n");
  const p = prepareText(src, "main.typ");

  test("sends only the prose: no code, math, raw, comments, labels or references", () => {
    expect(p.text).toContain("Intro to things");
    expect(p.text).toContain("Hello bold world, see and a link text. Math more -- fine.");
    for (const bad of ["#set", "page(", "Not prose", "x^2", "raw code", "a comment", "@ref", "http", "#link"]) expect(p.text, bad).not.toContain(bad);
    expect(p.scope).toBe("file");
  });

  test("headings and list items keep their own lines; a soft wrap does not", () => {
    expect(p.text).toContain("Intro to things\n\nHello");
    expect(p.text).toContain("This line is soft- wrapped here"); // wrapped lines join
    expect(p.text).toContain("item one\nitem two here"); // list items stay separate
    expect(p.text).toMatch(/item two here\n\nSecond para/);
  });

  test("every sent character maps back to the same character in the source", () => {
    for (let i = 0; i < p.text.length; i++) if (/\S/.test(p.text[i]!)) expect(src[p.map[i]!], `char ${i}`).toBe(p.text[i]);
  });

  test("a selection sends only what it covers", () => {
    const from = src.indexOf("Second para"), to = src.indexOf("think?") + 6;
    const sel = prepareText(src, "main.typ", { from, to });
    expect(sel.scope).toBe("selection");
    expect(sel.text).toBe(`Second para with and "quotes" ok, don't you think?`);
  });

  test("a document without prose is empty", () => {
    expect(prepareText(`#set page(width: 5cm)\n#let x = 1\n`, "a.typ").text).toBe("");
  });
});

describe("prepareText: Markdown and plain text", () => {
  const src = [
    "---", "title: Front matter", "---", "",
    "# A heading", "",
    "Some **bold** and _italic_ words with `inline code` and a [link text](https://example.com/x).", "snake_case_name stays.", "",
    "```js", "const hidden = 1;", "```", "",
    "- first item", "- second item", "",
    "> quoted line", "",
    "| a | b |", "|---|---|", "| c | d |", "",
    "***", "Last paragraph.",
  ].join("\n");
  const p = prepareText(src, "notes/a.md");

  test("strips syntax lightly and drops code and front matter", () => {
    expect(p.text).toBe([
      "A heading", "",
      "Some bold and italic words with and a link text. snake_case_name stays.", "",
      "first item", "second item", "", "quoted line", "", "a b", "c d", "",
      "Last paragraph.",
    ].join("\n"));
  });

  test("maps back to the source", () => {
    for (let i = 0; i < p.text.length; i++) if (/\S/.test(p.text[i]!)) expect(src[p.map[i]!]).toBe(p.text[i]);
  });

  test("plain text is sent as written, whitespace tidied", () => {
    const t = prepareText("First   line\nsecond line\n\n\n\nNew   paragraph.  \n", "x.txt");
    expect(t.text).toBe("First line second line\n\nNew paragraph.");
  });
});

describe("limits", () => {
  const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} has some words in it. And a second sentence follows here.`).join("\n\n");
  test("firstChunk cuts on a paragraph boundary, never mid-sentence, and keeps the map", () => {
    const p = prepareText(long, "n.md");
    const c = firstChunk(p, 500);
    expect(c.text.length).toBeLessThanOrEqual(500);
    expect(c.text.endsWith("follows here.")).toBe(true);
    expect(p.text.startsWith(c.text)).toBe(true);
    expect(c.map).toHaveLength(c.text.length);
    expect(firstChunk(p, 100_000)).toBe(p);
  });
  test("without paragraph breaks it cuts at a sentence, then a space", () => {
    const one = prepareText("Sentence one is here. Sentence two is here. Sentence three is here.", "n.txt");
    expect(firstChunk(one, 50).text).toBe("Sentence one is here. Sentence two is here.");
    expect(firstChunk(prepareText("aaa bbb ccc ddd eee", "n.txt"), 10).text).toBe("aaa bbb");
    expect(firstChunk(prepareText("abcdefghijklmnop", "n.txt"), 10).text).toBe("abcdefghij");
  });
  test("counts words like the server (CJK characters one each)", () => {
    expect(prepareText("one two  three", "n.txt").words).toBe(3);
    expect(prepareText("今日は天気です", "n.txt").words).toBe(7);
  });
});

describe("locateSentences", () => {
  const src = [
    "= Title", "",
    "I walked to the *harbour* today, and it was fine. A gull stole my sandwich.",
    "",
    "The gull stole   my\nsandwich again. Then #emph[the end] came.",
    "",
    "A gull stole my sandwich.",
  ].join("\n");
  const p = prepareText(src, "main.typ");

  test("finds sentences across markup and whitespace differences", () => {
    const [a, b] = locateSentences(p, ["I walked to the harbour today, and it was fine.", "Then the end came."]);
    expect(slice(src, a!)).toBe("I walked to the *harbour* today, and it was fine.");
    expect(slice(src, b!)).toBe("Then #emph[the end] came.");
  });

  test("a repeated sentence is matched to successive occurrences", () => {
    const hits = locateSentences(p, ["A gull stole my sandwich.", "A gull stole my sandwich."]);
    expect(hits[0]!.from).toBeLessThan(hits[1]!.from);
    expect(slice(src, hits[0]!)).toBe("A gull stole my sandwich.");
    expect(hits[1]!.from).toBe(src.lastIndexOf("A gull stole my sandwich."));
  });

  test("an entry that spans two sentences is one match; case and curly quotes do not matter; missing ones are null", () => {
    const [two, curly, missing] = locateSentences(p, ["fine. A gull stole my sandwich.", "the GULL stole my sandwich again.", "Nothing like this in the file."]);
    expect(slice(src, two!)).toBe("fine. A gull stole my sandwich.");
    expect(slice(src, curly!)).toContain("gull stole   my\nsandwich again.");
    expect(missing).toBeNull();
    const q = prepareText("He said \"it's fine\" and left the room quietly.", "a.txt");
    expect(locateSentences(q, ["He said “it’s fine” and left the room quietly."])[0]).toEqual({ from: 0, to: "He said \"it's fine\" and left the room quietly.".length });
  });

  test("a selection is searched on its own: an earlier identical sentence is not the match", () => {
    const text = "A gull stole my sandwich. Something else happens here.\n\nA gull stole my sandwich. And then more.";
    const from = text.lastIndexOf("A gull");
    const sel = prepareText(text, "n.txt", { from, to: text.length });
    expect(sel.range).toEqual({ from, to: text.length });
    expect(locateSentences(sel, ["A gull stole my sandwich."])[0]!.from).toBe(from);
    expect(locateSentences(prepareText(text, "n.txt"), ["A gull stole my sandwich."])[0]!.from).toBe(0);
  });

  test("lineColumn is 1-based", () => {
    expect(lineColumn("ab\ncd\nef", 0)).toEqual({ line: 1, column: 1 });
    expect(lineColumn("ab\ncd\nef", 4)).toEqual({ line: 2, column: 2 });
    expect(lineColumn("ab\ncd\nef", 6)).toEqual({ line: 3, column: 1 });
  });
});
