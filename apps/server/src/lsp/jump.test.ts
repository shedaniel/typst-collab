import { describe, expect, test } from "bun:test";
import { parseJump } from "./jump";

describe("parseJump", () => {
  test("reads one or more page/x/y triples", () => {
    expect(parseJump("1 20 65.859")).toEqual([{ page: 1, x: 20, y: 65.859 }]);
    expect(parseJump("1 20 30, 3 40.5 12,")).toEqual([{ page: 1, x: 20, y: 30 }, { page: 3, x: 40.5, y: 12 }]);
  });
  test("ignores malformed parts", () => {
    expect(parseJump("")).toEqual([]);
    expect(parseJump("0 1 2, x 1 2, 2 NaN 3, 2 1")).toEqual([]);
  });
});
