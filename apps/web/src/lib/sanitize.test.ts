// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { sanitizeHtml, sanitizeLayer } from "./sanitize";

const html = (s: string) => { const d = document.createElement("div"); d.innerHTML = sanitizeHtml(s); return d; };

describe("language-server documentation is sanitised", () => {
  it("scripts, event handlers, styles and classes never survive", () => {
    const d = html('<p onclick="x()" style="position:fixed;inset:0" class="evil" id="a">hi</p><script>alert(1)</script><img src=x onerror="alert(1)"><svg onload="alert(1)"></svg><iframe src="https://evil"></iframe><b onmouseover="x()">bold</b>');
    expect(d.innerHTML).toBe("<p>hi</p><b>bold</b>");
  });
  it.each([
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:x', 'file:///etc/passwd', '//evil.example/x',
  ])("a link to %s loses its href", (url) => {
    const a = html(`<a href="${url}">x</a>`).querySelector("a")!;
    expect(a.hasAttribute("href")).toBe(false);
  });
  it("http, https and mailto links stay and open safely in a new tab", () => {
    for (const url of ["https://typst.app/docs", "http://example.com/a?b=c", "mailto:me@example.com"]) {
      const a = html(`<a href="${url}" target="_self" onclick="x()">x</a>`).querySelector("a")!;
      expect(a.getAttribute("href")).toBe(url); expect(a.getAttribute("target")).toBe("_blank"); expect(a.getAttribute("rel")).toBe("noopener noreferrer"); expect(a.hasAttribute("onclick")).toBe(false);
    }
  });
  it("an in-page anchor stays but is not opened in a new tab", () => { const a = html('<a href="#top" target="_blank">x</a>').querySelector("a")!; expect(a.getAttribute("href")).toBe("#top"); expect(a.hasAttribute("target")).toBe(false); });
  it("keeps the formatting the documentation needs", () => {
    const d = html("<h3>f(x)</h3><p>Computes <code>x</code> and <em>y</em>.</p><pre><code>#f(1)</code></pre><ul><li>a</li><li>b</li></ul><table><tr><td colspan=\"2\">c</td></tr></table>");
    expect(d.querySelector("h3")!.textContent).toBe("f(x)"); expect(d.querySelectorAll("li")).toHaveLength(2); expect(d.querySelector("pre code")!.textContent).toBe("#f(1)"); expect(d.querySelector("td")!.getAttribute("colspan")).toBe("2");
  });
  it("mutation-XSS and nesting tricks are neutralised", () => {
    for (const evil of [
      '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;">',
      '<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>', '<form action="javascript:alert(1)"><button formaction="javascript:alert(1)">x</button></form>',
      '<a href="https://ok.example" style="background:url(javascript:alert(1))">x</a>', '<noscript><p title="</noscript><img src=x onerror=alert(1)>">', '<base href="https://evil/"><meta http-equiv="refresh" content="0;url=https://evil">',
    ]) {
      const out = sanitizeHtml(evil);
      expect(out).not.toMatch(/onerror|onload|javascript:|<script|<img|<svg|<form|<style|<base|<meta|style=|xlink/i);
    }
  });
  it("plain text with angle brackets is kept as text", () => expect(html("a &lt; b &amp;&amp; c &gt; d").textContent).toBe("a < b && c > d"));
});

describe("the preview's text layer", () => {
  it("loses scripts and handlers but keeps classes, styles and data attributes", () => {
    const el = document.createElement("div");
    el.innerHTML = '<span class="typst-content-text" style="left:1px" data-page="2" onmouseover="x()">t</span><script>alert(1)</script><a class="typst-content-link" href="javascript:alert(1)">l</a><iframe></iframe>';
    sanitizeLayer(el);
    expect(el.querySelector("script,iframe")).toBeNull();
    const span = el.querySelector("span")!;
    expect(span.className).toBe("typst-content-text"); expect(span.getAttribute("style")).toBe("left:1px"); expect(span.dataset.page).toBe("2"); expect(span.hasAttribute("onmouseover")).toBe(false);
    expect(el.querySelector("a")!.hasAttribute("href")).toBe(false);
  });
});
