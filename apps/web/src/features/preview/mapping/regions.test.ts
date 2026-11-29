import { describe, expect, test } from "vitest";
import { isExcluded, pickTarget, sameTarget, type RegionContext } from "./regions";

const A4 = { w: 595, h: 842, margins: { top: 70, bottom: 70, left: 70, right: 70 } };
// page 2 holds the table of contents (entries at y 120..200), the body starts on page 3; page 5 has a footnote
const ctx: RegionContext = {
  pages: [A4, A4, A4, A4, A4, A4],
  regions: { outline: [{ p: 2, y: 120 }, { p: 2, y: 140 }, { p: 2, y: 200 }], foot: [{ p: 5, y: 700 }], bib: [{ p: 6, y: 300 }] },
  inFootnote: false,
};

describe("isExcluded", () => {
  test("table of contents, headers/footers, footnotes, bibliography", () => {
    expect(isExcluded({ page: 2, x: 80, y: 150 }, ctx)).toBe(true);
    expect(isExcluded({ page: 2, x: 80, y: 400 }, ctx)).toBe(false); // body text after the TOC on the same page
    expect(isExcluded({ page: 3, x: 80, y: 40 }, ctx)).toBe(true); // running header
    expect(isExcluded({ page: 3, x: 80, y: 800 }, ctx)).toBe(true); // page number
    expect(isExcluded({ page: 5, x: 80, y: 710 }, ctx)).toBe(true);
    expect(isExcluded({ page: 5, x: 80, y: 710 }, { ...ctx, inFootnote: true })).toBe(false);
    expect(isExcluded({ page: 5, x: 80, y: 300 }, { ...ctx, inFootnote: true })).toBe(true);
    expect(isExcluded({ page: 6, x: 80, y: 500 }, ctx)).toBe(true);
    expect(isExcluded({ page: 9, x: 80, y: 500 }, ctx)).toBe(true); // no such page
  });
});

describe("pickTarget", () => {
  const tocEntry = { page: 2, x: 80, y: 140 }, body = { page: 4, x: 70, y: 300 };
  test("a heading repeated in the TOC maps to the body, never the TOC (exact)", () => {
    expect(pickTarget([tocEntry, body], ctx, { exact: true, last: null, currentPage: 2 })).toEqual(body);
    expect(pickTarget([tocEntry, body], ctx, { exact: true, last: { page: 1, x: 0, y: 0 }, currentPage: 1 })).toEqual(body);
  });
  test("…and with text matching too", () => {
    expect(pickTarget([tocEntry, body], ctx, { exact: false, last: null, currentPage: 2 })).toEqual(body);
  });
  test("only excluded candidates: stay put", () => {
    expect(pickTarget([tocEntry], ctx, { exact: true, last: null, currentPage: 3 })).toBeNull();
  });
  test("ambiguous heuristic matches without an anchor are rejected", () => {
    expect(pickTarget([{ page: 3, x: 70, y: 300 }, body], ctx, { exact: false, last: null, currentPage: 3 })).toBeNull();
  });
  test("heuristic matches are taken nearest the last target, but never far away", () => {
    const last = { page: 3, x: 70, y: 500 };
    expect(pickTarget([{ page: 3, x: 70, y: 600 }, { page: 5, x: 70, y: 300 }], ctx, { exact: false, last, currentPage: 3 })).toEqual({ page: 3, x: 70, y: 600 });
    expect(pickTarget([{ page: 1, x: 70, y: 300 }], { ...ctx, pages: Array(12).fill(A4) }, { exact: false, last: { page: 9, x: 0, y: 300 }, currentPage: 9 })).toBeNull();
  });
  test("exact matches may move anywhere", () => {
    expect(pickTarget([{ page: 1, x: 70, y: 300 }], { ...ctx, pages: Array(12).fill(A4) }, { exact: true, last: { page: 9, x: 0, y: 300 }, currentPage: 9 })).toEqual({ page: 1, x: 70, y: 300 });
  });
  test("sameTarget", () => {
    expect(sameTarget(body, { ...body, y: body.y + 1 })).toBe(true);
    expect(sameTarget(body, { ...body, page: 5 })).toBe(false);
    expect(sameTarget(null, body)).toBe(false);
  });
});
