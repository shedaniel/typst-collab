import { describe, expect, test } from "bun:test";
import { InvalidPathError, isTextPath, normalizePath } from "@typst-collab/shared";
import { identityFromRequest, ipFromRequest } from "../src/core/identity";
import { parseRange } from "../src/core/rest";
import { loadConfig } from "../src/core/config";

describe("path validation", () => {
  test("normalizes", () => {
    expect(normalizePath("//a/b/")).toBe("a/b");
    expect(normalizePath(" chapters/one.typ ")).toBe("chapters/one.typ");
  });
  test("rejects traversal and junk", () => {
    for (const bad of ["../x", "a//b", "a/../b", "a/./b", "", "/", "a\\b", "a/\u0000b", "a/b:c", "x".repeat(300), "a/".repeat(300) + "f"]) {
      expect(() => normalizePath(bad)).toThrow(InvalidPathError);
    }
  });
  test("text vs asset by extension", () => {
    expect(isTextPath("a/b.typ")).toBe(true);
    expect(isTextPath("a/b.PNG")).toBe(false);
    expect(isTextPath("Makefile")).toBe(false);
  });
});

describe("identity", () => {
  const req = (h: Record<string, string>) => new Request("http://x/", { headers: h });
  test("headers are decoded and sanitised", () => {
    const id = identityFromRequest(req({ "x-collab-name": encodeURIComponent("Zoë \u0007Fox"), "x-collab-icon": "fox", "x-collab-color": "#aabbcc", "x-forwarded-for": "10.1.2.3, 10.0.0.1" }));
    expect(id).toMatchObject({ name: "Zoë Fox", icon: "fox", color: "#aabbcc", ip: "10.1.2.3" });
    expect(identityFromRequest(req({ "x-collab-icon": "<script>", "x-collab-color": "red" }))).toMatchObject({ name: "Anonymous", icon: "owl", color: "#6b7280" });
  });
  test("ip precedence and validation", () => {
    expect(ipFromRequest(req({ "x-real-ip": "192.168.0.9" }))).toBe("192.168.0.9");
    expect(ipFromRequest(req({ "x-forwarded-for": "evil<script>" }), { requestIP: () => ({ address: "::ffff:10.0.0.5" }) })).toBe("10.0.0.5");
  });
});

describe("misc", () => {
  test("range parsing", () => {
    expect(parseRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=0-999", 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=100-", 100)).toBe("unsat");
    expect(parseRange("bytes=0-1,5-6", 100)).toBeNull();
    expect(parseRange(undefined, 100)).toBeNull();
  });
  test("config defaults", () => {
    const c = loadConfig({});
    expect(c.port).toBe(3000);
    expect(c.s3.forcePathStyle).toBe(true);
    expect(c.packageCacheDir.endsWith("/data/packages")).toBe(true);
    expect(() => loadConfig({ PORT: "abc" })).toThrow();
  });
});
