import { describe, expect, it } from "vitest";
import { markdownDestination, relativePath, resolveTarget, slugOf } from "./links";

const from = "notes/ideas/today.md";
const file = (path: string, fragment = "") => ({ type: "file", path, fragment });

describe("the link policy of Markdown notes", () => {
  it("lets http, https and mailto out, normalised", () => {
    expect(resolveTarget("https://example.com/a?b=c#d", from)).toEqual({ type: "external", href: "https://example.com/a?b=c#d" });
    expect(resolveTarget("HTTP://Example.com", from)).toEqual({ type: "external", href: "http://example.com/" });
    expect(resolveTarget("mailto:me@example.com", from)).toEqual({ type: "external", href: "mailto:me@example.com" });
  });
  it.each([
    "javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "java\nscript:alert(1)", "\u0001javascript:alert(1)", "&#106;avascript:alert(1)x".replace("&#106;", "j"),
    "data:text/html,<script>alert(1)</script>", "data:image/png;base64,AAAA", "vbscript:x", "file:///etc/passwd", "blob:https://x/1", "tel:123", "ftp://example.com/x", "C:/Windows/x", "view-source:https://x",
  ])("refuses %j", (href) => {
    expect(resolveTarget(href, from)).toBeNull();
  });
  it("refuses network-path references, backslashes and empty targets", () => {
    for (const href of ["//evil.example/x", "///evil", "\\\\evil\\x", "..\\..\\x", "a\\b.md", "", "   ", "?x", "?"]) expect(resolveTarget(href, from)).toBeNull();
  });
  it("resolves a relative path against the folder of the note", () => {
    expect(resolveTarget("other.md", from)).toEqual(file("notes/ideas/other.md"));
    expect(resolveTarget("./img/a.png", from)).toEqual(file("notes/ideas/img/a.png"));
    expect(resolveTarget("../top.md", from)).toEqual(file("notes/top.md"));
    expect(resolveTarget("../../main.typ", from)).toEqual(file("main.typ"));
  });
  it("a leading slash is the project root", () => {
    expect(resolveTarget("/images/a.png", from)).toEqual(file("images/a.png"));
  });
  it("never leaves the project", () => {
    for (const href of ["../../../x", "../../../../etc/passwd", "/../x", "a/../../../../x", "%2e%2e/%2e%2e/%2e%2e/x", "..%2f..%2f..%2fx", "%2E%2E%2F%2E%2E%2F%2E%2E%2Fx"]) expect(resolveTarget(href, from)).toBeNull();
    expect(resolveTarget("../../x", "a.md")).toBeNull();
    expect(resolveTarget("..", "a.md")).toBeNull();
    expect(resolveTarget("../x", "a.md")).toBeNull();
  });
  it("decodes percent escapes once and keeps odd names as names", () => {
    expect(resolveTarget("my%20notes.md", "a.md")).toEqual(file("my notes.md"));
    expect(resolveTarget("%252e%252e/x.md", "a.md")).toEqual(file("%2e%2e/x.md")); // double-encoded: a folder literally called %2e%2e, still inside
    expect(resolveTarget("%E0%A4%A", "a.md")).toBeNull(); // malformed escape
    expect(resolveTarget("a%00b.md", "a.md")).toBeNull();
  });
  it("splits off query and fragment", () => {
    expect(resolveTarget("other.md#section-2", from)).toEqual(file("notes/ideas/other.md", "section-2"));
    expect(resolveTarget("other.md?x=1#a", from)).toEqual(file("notes/ideas/other.md", "a"));
  });
  it("in-page anchors", () => {
    expect(resolveTarget("#a-heading", from)).toEqual({ type: "anchor", id: "a-heading" });
    expect(resolveTarget("#caf%C3%A9", from)).toEqual({ type: "anchor", id: "café" });
  });
  it("is not fooled by long or odd input", () => {
    expect(resolveTarget("a".repeat(5000), from)).toBeNull();
    expect(resolveTarget("x".repeat(300) + "/" + "y".repeat(300), from)).toBeNull(); // segment too long for a project path
  });
});

describe("paths between notes and images", () => {
  it("relativePath", () => {
    expect(relativePath("notes.md", "images/a.png")).toBe("images/a.png");
    expect(relativePath("docs/n.md", "images/a.png")).toBe("../images/a.png");
    expect(relativePath("docs/deep/n.md", "docs/images/a.png")).toBe("../images/a.png");
    expect(relativePath("docs/n.md", "docs/a.png")).toBe("a.png");
  });
  it("relativePath resolves back to the same file", () => {
    for (const [a, b] of [["a.md", "x/y.png"], ["p/q/r.md", "x/y.png"], ["p/q/r.md", "p/z.png"], ["p/r.md", "p/q/y.png"]] as const) {
      expect(resolveTarget(relativePath(a, b), a)).toEqual(file(b));
    }
  });
  it("markdownDestination wraps what a bare destination cannot hold", () => {
    expect(markdownDestination("images/a.png")).toBe("images/a.png");
    expect(markdownDestination("images/my pic (1).png")).toBe("<images/my pic (1).png>");
  });
  it("slugs follow the GitHub rule and stay unique", () => {
    const seen = new Map<string, number>();
    expect(slugOf("Hello, World!", seen)).toBe("hello-world");
    expect(slugOf("Hello, World!", seen)).toBe("hello-world-1");
    expect(slugOf("  ", seen)).toBe("section");
    expect(slugOf("Über uns", seen)).toBe("über-uns");
  });
});
