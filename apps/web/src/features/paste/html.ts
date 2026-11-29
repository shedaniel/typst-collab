import { escapeInline, inlineRaw, rawBlock, str } from "./escape";

/**
 * Rich clipboard HTML (Word, Google Docs, LibreOffice, web pages) → Typst markup.
 *
 * Headings, paragraphs, bold/italic/underline/strike/super/sub/highlight (tags and inline styles, incl. Google Docs'
 * `<b style="font-weight:normal">` wrapper), lists (HTML lists and Word's `mso-list` paragraphs), links, inline code and
 * code blocks, block quotes, tables (with header rows and col/row spans) → `#table`, images → links to their URL (they
 * are not uploaded). Returns null when the HTML adds nothing over the plain text or is code from an editor/IDE, so the
 * caller pastes the plain text unchanged.
 */

export interface HtmlConversion { typst: string; images: string[]; tables: number }

interface Ctx { images: string[]; tables: number; listDepth: number }

const SKIP = new Set(["SCRIPT", "STYLE", "META", "LINK", "TITLE", "HEAD", "TEMPLATE", "NOSCRIPT", "SVG", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "IFRAME", "OBJECT"]);
const BLOCK = new Set(["P", "DIV", "SECTION", "ARTICLE", "MAIN", "HEADER", "FOOTER", "ASIDE", "NAV", "FIGURE", "FIGCAPTION", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "PRE", "BLOCKQUOTE", "TABLE", "HR", "DL", "DT", "DD", "ADDRESS", "CENTER"]);
const MONO = /monospace|menlo|consolas|courier|monaco|jetbrains|fira code|source code|sf mono|cascadia/i;

const isEl = (n: Node): n is HTMLElement => n.nodeType === 1;
const styleOf = (el: Element) => (el.getAttribute("style") ?? "").toLowerCase();

/** Is this clipboard HTML really code (VS Code, JetBrains, GitHub code views)? Then the plain text wins. */
export function looksLikeCodeHtml(html: string, doc: Document): boolean {
  if (/vscode|data-code-block|class="?(?:blob-code|highlight|hljs|shiki|cm-line)/i.test(html)) return true;
  const body = doc.body;
  const text = (body.textContent ?? "").trim();
  if (!text) return false;
  // everything sits in <pre>/<code> or in monospace-styled elements
  let monoChars = 0;
  const walk = (n: Node, mono: boolean) => {
    if (n.nodeType === 3) { if (mono) monoChars += (n.textContent ?? "").trim().length; return; }
    if (!isEl(n)) return;
    const m = mono || n.tagName === "PRE" || n.tagName === "CODE" || MONO.test(styleOf(n)) || MONO.test(n.getAttribute("face") ?? "");
    n.childNodes.forEach((c) => walk(c, m));
  };
  walk(body, false);
  return monoChars / text.replace(/\s+/g, "").length > 0.85;
}

interface Marks { b: boolean; i: boolean; u: boolean; s: boolean; sup: boolean; sub: boolean; hl: boolean; code: boolean }
const NO_MARKS: Marks = { b: false, i: false, u: false, s: false, sup: false, sub: false, hl: false, code: false };

function marksOf(el: HTMLElement, m: Marks): Marks {
  const t = el.tagName, st = styleOf(el);
  const next = { ...m };
  if (t === "B" || t === "STRONG") next.b = true;
  if (t === "I" || t === "EM" || t === "CITE" || t === "DFN") next.i = true;
  if (t === "U" || t === "INS") next.u = true;
  if (t === "S" || t === "STRIKE" || t === "DEL") next.s = true;
  if (t === "SUP") next.sup = true;
  if (t === "SUB") next.sub = true;
  if (t === "MARK") next.hl = true;
  if (t === "CODE" || t === "KBD" || t === "SAMP" || t === "TT") next.code = true;
  const fw = /font-weight\s*:\s*(\w+)/.exec(st)?.[1];
  if (fw) next.b = fw === "bold" || fw === "bolder" || Number(fw) >= 600;
  const fs = /font-style\s*:\s*(\w+)/.exec(st)?.[1];
  if (fs) next.i = fs === "italic" || fs === "oblique";
  const td = /text-decoration(?:-line)?\s*:\s*([^;]+)/.exec(st)?.[1];
  if (td) { if (td.includes("underline")) next.u = true; if (td.includes("line-through")) next.s = true; if (td.includes("none")) { next.u = false; next.s = false; } }
  const va = /vertical-align\s*:\s*(\w+)/.exec(st)?.[1];
  if (va === "super") next.sup = true;
  if (va === "sub") next.sub = true;
  if (MONO.test(st) && t !== "PRE") next.code = true;
  return next;
}

/** A run of inline text with the same marks. */
interface Run { text: string; marks: Marks; href?: string; raw?: string }

function inlineRuns(node: Node, marks: Marks, ctx: Ctx, out: Run[], href?: string) {
  if (node.nodeType === 3) { out.push({ text: (node.textContent ?? "").replace(/ /g, " "), marks, href }); return; }
  if (!isEl(node) || SKIP.has(node.tagName) || node.tagName.includes(":")) return; // <o:p> and friends
  const t = node.tagName;
  if (/mso-list\s*:\s*ignore/.test(styleOf(node))) return;
  if (t === "BR") { out.push({ text: "", raw: " \\\n", marks }); return; }
  if (t === "IMG") {
    const src = node.getAttribute("src") ?? "";
    if (/^https?:/i.test(src)) { ctx.images.push(src); out.push({ text: "", raw: `#link(${str(src)})[${escapeInline(node.getAttribute("alt") || "image")}]`, marks: NO_MARKS }); }
    return;
  }
  let link = href;
  if (t === "A") { const h = node.getAttribute("href") ?? ""; if (/^(https?:|mailto:)/i.test(h)) link = h; }
  const m = marksOf(node, marks);
  node.childNodes.forEach((c) => inlineRuns(c, m, ctx, out, link));
}

/** Renders runs to markup, merging neighbours with equal marks and keeping whitespace outside the markers. */
function renderRuns(runs: Run[]): string {
  // merge
  const merged: Run[] = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && !r.raw && !last.raw && last.href === r.href && JSON.stringify(last.marks) === JSON.stringify(r.marks)) last.text += r.text;
    else merged.push({ ...r });
  }
  let out = "";
  // group consecutive runs with the same link
  for (let i = 0; i < merged.length;) {
    const href = merged[i]!.href;
    let j = i;
    while (j < merged.length && merged[j]!.href === href) j++;
    const inner = merged.slice(i, j).map((r, k) => {
      if (r.raw) return r.raw;
      const prev = merged[i + k - 1]?.text ?? "", next = merged[i + k + 1]?.text ?? "";
      const glued = (/\w$/.test(prev) && /^\S/.test(r.text)) || (/^\w/.test(next) && /\S$/.test(r.text));
      return styled(r.text.replace(/[\t\r\n ]+/g, " "), r.marks, glued);
    }).join("");
    if (href) {
      const plain = merged.slice(i, j).map((r) => r.text).join("").trim();
      out += plain === href || plain === href.replace(/^mailto:/, "") ? (/^https?:/.test(href) ? href : `#link(${str(href)})`) : `#link(${str(href)})[${inner.trim()}]`;
    } else out += inner;
    i = j;
  }
  return out;
}

function styled(text: string, m: Marks, glued: boolean): string {
  if (!text) return "";
  if (!text.trim()) return " ";
  const lead = /^\s*/.exec(text)![0] ? " " : "", trail = /\s*$/.exec(text)![0] ? " " : "";
  const core = text.trim();
  let s = m.code ? inlineRaw(core) : escapeInline(core);
  if (!m.code) {
    // `*…*` / `_…_` only work at word boundaries; inside a word use the function forms
    if (m.b) s = glued ? `#strong[${s}]` : `*${s}*`;
    if (m.i) s = glued ? `#emph[${s}]` : `_${s}_`;
  }
  if (m.u) s = `#underline[${s}]`;
  if (m.s) s = `#strike[${s}]`;
  if (m.sup) s = `#super[${s}]`;
  if (m.sub) s = `#sub[${s}]`;
  if (m.hl) s = `#highlight[${s}]`;
  return lead + s + trail;
}

const inline = (el: Node, ctx: Ctx, marks = NO_MARKS) => {
  const runs: Run[] = [];
  el.childNodes.forEach((c) => inlineRuns(c, marks, ctx, runs));
  return renderRuns(runs).replace(/[ \t]+/g, " ").replace(/ ?\\\n ?/g, " \\\n").trim();
};

/** Word's list paragraphs: `mso-list:l0 level2 lfo1` + a bullet/number in an mso-list:Ignore span. */
function wordList(el: HTMLElement): { level: number; ordered: boolean } | null {
  const st = styleOf(el);
  const m = /mso-list\s*:\s*l\d+\s+level(\d+)/.exec(st);
  if (!m && !/MsoListParagraph/i.test(el.className)) return null;
  const marker = [...el.querySelectorAll("span")].find((s) => /mso-list\s*:\s*ignore/.test(styleOf(s)))?.textContent?.trim() ?? "";
  return { level: Number(m?.[1] ?? 1), ordered: /^(\(?[0-9a-zA-Z]{1,3}[.)])$/.test(marker) };
}

function blocks(parent: Node, ctx: Ctx, out: string[]) {
  let pending: Node[] = [];
  const flushInline = () => {
    if (!pending.length) return;
    const wrap = parent.ownerDocument!.createElement("span");
    pending.forEach((n) => wrap.appendChild(n.cloneNode(true)));
    const s = inline(wrap, ctx);
    if (s) out.push(s);
    pending = [];
  };
  parent.childNodes.forEach((n) => {
    if (!isEl(n)) { if (n.nodeType === 3) pending.push(n); return; }
    if (SKIP.has(n.tagName) || n.tagName.includes(":")) return;
    // Google Docs wraps the whole selection in a non-bold <b>; treat unknown wrappers holding blocks as transparent
    const hasBlockChild = [...n.children].some((c) => BLOCK.has(c.tagName));
    if (!BLOCK.has(n.tagName) && !hasBlockChild) { pending.push(n); return; }
    flushInline();
    block(n, ctx, out);
  });
  flushInline();
}

function block(el: HTMLElement, ctx: Ctx, out: string[]) {
  const t = el.tagName;
  const h = /^H([1-6])$/.exec(t);
  if (h) { const s = inline(el, ctx).replace(/^\*(.*)\*$/, "$1").replace(/ \\\n/g, " "); if (s) out.push(`${"=".repeat(Number(h[1]))} ${s}`); return; }
  if (t === "HR") { out.push("#line(length: 100%)"); return; }
  if (t === "PRE") {
    const lang = /(?:language|lang)-([\w+-]+)/.exec(`${el.className} ${el.querySelector("code")?.className ?? ""}`)?.[1] ?? "";
    out.push(rawBlock((el.textContent ?? "").replace(/ /g, " "), lang));
    return;
  }
  if (t === "UL" || t === "OL") { list(el, ctx, out, 0); return; }
  if (t === "BLOCKQUOTE") {
    const inner: string[] = [];
    blocks(el, ctx, inner);
    if (inner.length) out.push(`#quote(block: true)[\n  ${inner.join("\n\n").replace(/\n/g, "\n  ")}\n]`);
    return;
  }
  if (t === "TABLE") { const s = table(el, ctx); if (s) out.push(s); return; }
  if (t === "P" || t === "DIV") {
    const wl = wordList(el);
    if (wl) {
      const s = inline(el, ctx);
      if (s) out.push(`${"  ".repeat(wl.level - 1)}${wl.ordered ? "+" : "-"} ${s}`);
      return;
    }
  }
  if ([...el.children].some((c) => BLOCK.has(c.tagName))) { blocks(el, ctx, out); return; }
  const s = inline(el, ctx);
  if (s) out.push(s);
}

function list(el: HTMLElement, ctx: Ctx, out: string[], depth: number) {
  const marker = el.tagName === "OL" ? "+" : "-";
  const lines: string[] = [];
  for (const li of el.children) {
    if (li.tagName !== "LI") continue;
    const own = li.ownerDocument.createElement("span");
    const nested: HTMLElement[] = [];
    li.childNodes.forEach((c) => { if (isEl(c) && (c.tagName === "UL" || c.tagName === "OL")) nested.push(c); else own.appendChild(c.cloneNode(true)); });
    const text = inline(own, ctx).replace(/ \\\n/g, " ");
    lines.push(`${"  ".repeat(depth)}${marker} ${text}`);
    for (const n of nested) { const sub: string[] = []; list(n, ctx, sub, depth + 1); lines.push(...sub); }
  }
  // list items are one block (no blank lines between items)
  if (depth === 0) out.push(lines.join("\n")); else out.push(...lines);
}

function table(el: HTMLElement, ctx: Ctx): string | null {
  const rows = [...el.querySelectorAll("tr")].filter((tr) => tr.closest("table") === el);
  if (!rows.length) return null;
  // column count honouring colspans of the widest row
  const width = Math.max(...rows.map((r) => [...r.children].filter((c) => c.tagName === "TD" || c.tagName === "TH").reduce((n, c) => n + Math.max(1, Number(c.getAttribute("colspan") ?? 1)), 0)));
  if (!width) return null;
  const headRows = rows.filter((r) => r.parentElement?.tagName === "THEAD" || (r === rows[0] && [...r.children].every((c) => c.tagName === "TH")));
  const cell = (c: Element) => {
    const span = Number(c.getAttribute("colspan") ?? 1), rspan = Number(c.getAttribute("rowspan") ?? 1);
    const inner: string[] = [];
    blocks(c, ctx, inner);
    const body = inner.join(" \\\n").replace(/\n\n/g, " \\\n");
    const args = [span > 1 ? `colspan: ${span}` : "", rspan > 1 ? `rowspan: ${rspan}` : ""].filter(Boolean);
    return args.length ? `table.cell(${args.join(", ")})[${body}]` : `[${body}]`;
  };
  const line = (r: Element) => [...r.children].filter((c) => c.tagName === "TD" || c.tagName === "TH").map(cell).join(", ");
  const lines = [`  columns: ${width},`];
  if (headRows.length) lines.push(`  table.header(${headRows.map(line).join(", ")}),`);
  for (const r of rows) if (!headRows.includes(r)) lines.push(`  ${line(r)},`);
  ctx.tables++;
  return `#table(\n${lines.join("\n")}\n)`;
}

/** Convert clipboard HTML; null = nothing worth converting (paste the plain text). */
export function htmlToTypst(html: string, plain: string, parse: (html: string) => Document = (h) => new DOMParser().parseFromString(h, "text/html")): HtmlConversion | null {
  if (!html.trim()) return null;
  const doc = parse(html);
  if (looksLikeCodeHtml(html, doc)) return null;
  const ctx: Ctx = { images: [], tables: 0, listDepth: 0 };
  const out: string[] = [];
  blocks(doc.body, ctx, out);
  // consecutive list items (Word emits one paragraph per item) stay one tight list
  const isItem = (b: string) => /^\s*[-+] /.test(b) && !b.includes("\n\n");
  const typst = out.filter((b) => b.trim()).reduce((acc, b, i, all) => acc + (i === 0 ? "" : isItem(b) && isItem(all[i - 1]!) ? "\n" : "\n\n") + b, "").replace(/\n{3,}/g, "\n\n").trim();
  if (!typst) return null;
  // nothing gained: same words, no markup → keep the user's plain text
  const norm = (s: string) => s.replace(/\\(.)/g, "$1").replace(/\s+/g, " ").trim();
  if (norm(typst) === norm(plain) && !/[*_=#]|^[-+] /m.test(typst.replace(/\\./g, ""))) return null;
  return { typst, images: ctx.images, tables: ctx.tables };
}
