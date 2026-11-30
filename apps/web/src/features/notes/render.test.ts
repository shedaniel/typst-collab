// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { blocksOf, codeBlocksOf, renderBlock, renderMarkdown, type RenderContext } from "./render";
import { BlockList, blockAtLine } from "./blockList";

const files: Record<string, { type: "file" | "asset"; updatedAt?: number }> = {
  "notes/a.md": { type: "file" }, "notes/b.md": { type: "file" }, "main.typ": { type: "file" },
  "notes/img/pic.png": { type: "asset", updatedAt: 7 }, "doc.pdf": { type: "asset" }, "logo.svg": { type: "asset" },
};
const ctx: RenderContext = { projectId: "p1", path: "notes/a.md", lookup: (p) => files[p] };
const render = (md: string) => renderMarkdown(md, ctx);
const html = (md: string) => render(md).innerHTML;

describe("rendering Markdown notes", () => {
  it("renders the GitHub flavour: tables, task lists, strikethrough, autolinks", () => {
    const d = render("# Title\n\n- [x] done\n- [ ] todo\n\n| a | b |\n|---|:-:|\n| 1 | 2 |\n\n~~gone~~ https://example.com\n");
    expect(d.querySelector("h1")!.textContent).toBe("Title");
    const boxes = [...d.querySelectorAll("input")];
    expect(boxes.map((b) => b.hasAttribute("checked"))).toEqual([true, false]);
    expect(boxes.every((b) => b.getAttribute("type") === "checkbox" && b.hasAttribute("disabled"))).toBe(true);
    expect(d.querySelectorAll("th")).toHaveLength(2);
    expect(d.querySelector("th[align=center]")).not.toBeNull();
    expect(d.querySelector("del")!.textContent).toBe("gone");
    const a = d.querySelector("a")!;
    expect(a.getAttribute("href")).toBe("https://example.com/");
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
  });

  describe("security", () => {
    it("drops scripts, event handlers, styles and frames, whatever the markup", () => {
      const d = render('<script>alert(1)</script>\n\n<p onclick="x()" style="position:fixed" id="a" class="evil" data-x="1" aria-label="x">hi</p>\n\n<iframe src="https://evil"></iframe>\n\n<style>*{display:none}</style>\n\n<form action="/x"><input name="a" value="b"><button>go</button></form>\n\n<svg onload="alert(1)"><circle/></svg>\n\n<math><mi>x</mi></math>');
      expect(d.querySelector("script, iframe, style, form, button, svg, math, object, embed")).toBeNull();
      const p = d.querySelector("p")!;
      expect(p.getAttributeNames()).toEqual(["data-line"].filter(() => false));
      expect(p.textContent).toBe("hi");
      expect(d.innerHTML).not.toMatch(/onclick|onload|onerror|style=|alert\(1\)|evil|aria-|data-x/);
    });
    it("an image with onerror never survives, and its source is not loaded", () => {
      const d = render('<img src=x onerror="alert(1)">\n\n![a](https://evil.example/t.png)\n\n![b](data:image/png;base64,AAAA)\n\n<img src="//evil/x.png">');
      expect(d.querySelector("img")).toBeNull();
      expect(d.innerHTML).not.toMatch(/onerror|alert/);
      expect(d.innerHTML).not.toContain("data:image");
      expect(d.querySelectorAll(".md-img--blocked")).toHaveLength(3); // https, data:, //host (the bare `x` is a project path that does not exist)
      expect(d.querySelectorAll(".md-img--missing")).toHaveLength(1);
      expect(d.querySelector("a.md-img--blocked")!.getAttribute("href")).toBe("https://evil.example/t.png");
      expect(d.querySelector("a.md-img--blocked")!.getAttribute("rel")).toBe("noopener noreferrer");
    });
    it("javascript: links lose their href, in Markdown and in raw HTML", () => {
      for (const md of ["[x](javascript:alert(1))", '<a href="javascript:alert(1)">x</a>', '<a href="JaVa\tScRiPt:alert(1)">x</a>', "[x](  javascript:alert(1))", "[x](data:text/html;base64,PHNjcmlwdD4=)", "[x](vbscript:msgbox)", '<a href="&#106;avascript:alert(1)">x</a>', "<javascript:alert(1)>"]) {
        const d = render(md);
        for (const a of d.querySelectorAll("a")) expect(a.hasAttribute("href")).toBe(false);
        const attrs = [...d.querySelectorAll("*")].flatMap((el) => el.getAttributeNames().map((n) => el.getAttribute(n) ?? ""));
        expect(attrs.join(" ")).not.toMatch(/javascript:|vbscript:|data:/i); // (the words may remain as inert text)
      }
    });
    it("relative links cannot leave the project", () => {
      const d = render("[a](../../x.md) [b](../../../etc/passwd) [c](%2e%2e/%2e%2e/x) [d](//evil.example/x) [e](\\\\server\\share)");
      const links = [...d.querySelectorAll("a")];
      expect(links).toHaveLength(5);
      expect(links.every((a) => !a.hasAttribute("href") && a.classList.contains("is-dead"))).toBe(true);
    });
    it("images cannot reach outside the project either", () => {
      const d = render("![x](../../../secret.png)");
      expect(d.querySelector("img")).toBeNull();
      expect(d.querySelector(".md-img")).not.toBeNull();
    });
    it("nothing from the source becomes a class, id, style, name or aria attribute", () => {
      const d = render('# Heading {#custom}\n\n<div class="admin" id="root" style="x" name="n" aria-hidden="true" role="button" tabindex="0" contenteditable="true">x</div>\n\n<span title="ok" lang="en" dir="rtl" hidden>y</span>');
      for (const el of d.querySelectorAll("*")) {
        for (const a of el.getAttributeNames()) expect(["title", "align", "colspan", "rowspan", "start", "type", "checked", "disabled", "open", "href", "src", "alt", "loading", "decoding", "target", "rel", "data-line", "class", "data-md-file", "data-md-anchor"]).toContain(a);
      }
      expect(d.querySelector("[id]")).toBeNull();
      expect(d.querySelector("[class]")).toBeNull();
    });
    it("a code fence keeps only its language class, shaped like one", () => {
      expect(render("```js\nlet a\n```").querySelector("code")!.className).toBe("language-js");
      const d = render('<pre><code class="language-x evil">a</code></pre>\n\n<pre><code class="x&quot; onmouseover=&quot;y">b</code></pre>');
      for (const c of d.querySelectorAll("code")) expect(c.hasAttribute("class")).toBe(false);
    });
    it("form controls become, at most, a disabled checkbox", () => {
      const d = render('<input type="text" name="q" value="v" autofocus onfocus="x()"> <input type="checkbox" checked formaction="/x">');
      for (const i of d.querySelectorAll("input")) expect(i.getAttributeNames().sort()).toEqual(i.hasAttribute("checked") ? ["checked", "disabled", "type"] : ["disabled", "type"]);
    });
    it("mutation tricks stay inert", () => {
      for (const evil of [
        "<math><mtext><table><mglyph><style><!--</style><img title=\"--&gt;&lt;img src=1 onerror=alert(1)&gt;\">",
        "<svg><desc><![CDATA[</desc><script>alert(1)</script>]]></svg>",
        "<noscript><p title=\"</noscript><img src=x onerror=alert(1)>\">",
        "<a href=\"x\" onfocus=alert(1) autofocus>t</a>",
        "<details open ontoggle=alert(1)>x</details>",
        "<base href=\"https://evil/\"><a href=\"a\">x</a>",
        "<meta http-equiv=refresh content=\"0;url=https://evil\">",
        "<link rel=stylesheet href=https://evil/x.css>",
        "<object data=\"https://evil\"></object><embed src=\"https://evil\">",
      ]) {
        const d = render(evil);
        expect(d.innerHTML).not.toMatch(/onerror|onfocus|ontoggle|<script|<base|<meta|<link|<object|<embed|<svg/i);
        expect(d.querySelectorAll("[onerror], [onfocus], [ontoggle]")).toHaveLength(0);
      }
    });
  });

  describe("links and images inside the project", () => {
    it("a link to another note opens it in the app, not as a page", () => {
      const a = render("[b](b.md) [typ](../main.typ#x)").querySelectorAll("a");
      expect([...a].map((x) => x.dataset.mdFile)).toEqual(["notes/b.md", "main.typ"]);
      expect(a[0]!.getAttribute("href")).toBe("?file=notes%2Fb.md");
      expect(a[0]!.hasAttribute("target")).toBe(false);
    });
    it("a link to a file that does not exist is dead, to an asset opens it in a new tab", () => {
      const a = render("[x](nope.md) [pdf](../doc.pdf)").querySelectorAll("a");
      expect(a[0]!.classList.contains("is-dead")).toBe(true);
      expect(a[0]!.hasAttribute("href")).toBe(false);
      expect(a[1]!.getAttribute("href")).toBe("/api/projects/p1/assets/doc.pdf");
      expect(a[1]!.getAttribute("target")).toBe("_blank");
    });
    it("in-page anchors stay in the page", () => {
      const a = render("[up](#my-section)").querySelector("a")!;
      expect(a.dataset.mdAnchor).toBe("my-section");
      expect(a.hasAttribute("target")).toBe(false);
    });
    it("a project image resolves relative to the note and goes through the asset route", () => {
      const img = render("![the pic](img/pic.png)").querySelector("img")!;
      expect(img.getAttribute("src")).toBe("/api/projects/p1/assets/notes/img/pic.png?v=7");
      expect(img.getAttribute("alt")).toBe("the pic");
      expect(img.getAttribute("loading")).toBe("lazy");
    });
    it("a missing image or a non-image asset is a labelled placeholder", () => {
      const d = render("![gone](img/none.png) ![pdf](../doc.pdf) ![note](b.md)");
      expect(d.querySelector("img")).toBeNull();
      expect(d.querySelectorAll(".md-img--missing")).toHaveLength(3);
    });
    it("asset paths with odd characters are encoded", () => {
      const c: RenderContext = { ...ctx, lookup: (p) => (p === "notes/my pics/a b.png" ? { type: "asset" } : undefined) };
      expect(renderMarkdown("![x](<my pics/a b.png>)", c).querySelector("img")!.getAttribute("src")).toBe("/api/projects/p1/assets/notes/my%20pics/a%20b.png");
    });
  });

  describe("blocks", () => {
    it("knows the source line of every block", () => {
      const text = "# One\n\npara a\npara b\n\n```js\ncode\n```\n\n- x\n- y\n";
      expect(blocksOf(text).map((b) => [b.token.type, b.line])).toEqual([["heading", 1], ["paragraph", 3], ["code", 6], ["list", 10]]);
    });
    it("lists the fenced code blocks that name a language", () => {
      const nodes = renderBlock(blocksOf("```python\nx = 1\n```\n\n```\nplain\n```")[0]!, ctx);
      expect(codeBlocksOf(nodes).map((c) => c.lang)).toEqual(["python"]);
    });
    it("re-renders only what changed and keeps the other nodes", () => {
      const host = document.createElement("div");
      const list = new BlockList(host);
      list.update("# T\n\none\n\ntwo\n", ctx, "k");
      const [h, p1, p2] = [...host.children];
      list.update("# T\n\none\n\ntwo changed\n", ctx, "k");
      expect(host.children[0]).toBe(h);
      expect(host.children[1]).toBe(p1);
      expect(host.children[2]).not.toBe(p2);
      expect(host.children[2]!.textContent).toBe("two changed");
      list.update("# T\n\nnew\n\none\n\ntwo changed\n", ctx, "k");
      expect(host.children[2]).toBe(p1);
      expect([...host.children].map((c) => (c as HTMLElement).dataset.line)).toEqual(["1", "3", "5", "7"]);
      expect(blockAtLine(host, 6)!.textContent).toBe("one");
      expect(blockAtLine(host, 1)!.tagName).toBe("H1");
    });
    it("a different context (the files that exist changed) renders again", () => {
      const host = document.createElement("div");
      const list = new BlockList(host);
      list.update("[x](b.md)", ctx, "k1");
      const first = host.firstElementChild;
      list.update("[x](b.md)", ctx, "k2");
      expect(host.firstElementChild).not.toBe(first);
    });
    it("gives headings anchors by slug, without ids", () => {
      const host = document.createElement("div");
      new BlockList(host).update("# Hello, World\n\n## Hello, World\n", ctx, "k");
      expect([...host.querySelectorAll("h1, h2")].map((h) => (h as HTMLElement).dataset.slug)).toEqual(["hello-world", "hello-world-1"]);
      expect(host.querySelector("[id]")).toBeNull();
    });
  });

  it("an empty note renders nothing", () => { expect(html("")).toBe(""); expect(html("\n\n  \n")).toBe(""); });
  it("copes with a large note", () => {
    const big = Array.from({ length: 3000 }, (_, i) => `## Section ${i}\n\nSome *text* with a [link](https://example.com/${i}).\n`).join("\n");
    expect(render(big).querySelectorAll("h2")).toHaveLength(3000);
  });
});
