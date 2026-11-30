import DOMPurify from "dompurify";
import { Marked, type Token } from "marked";
import { IMAGE_EXTENSIONS, extname } from "@typst-collab/shared";
import { assetUrl } from "~/lib/api";
import { resolveTarget } from "./links";

/*
 * Markdown notes are written by anyone who can edit the project (guests included) and rendered in every viewer's browser, so the
 * pipeline is: marked (text -> HTML string) -> DOMPurify with a strict allowlist -> our own pass over the sanitised DOM, which
 * applies the URL policy (links.ts) to every `href` / `src` and adds the only classes and attributes the preview uses. Nothing
 * from the source survives that is not on a list: no `class`, `id`, `style`, `aria-*`, `data-*`, no scripts, forms, frames, SVG,
 * event handlers, and no remote or `data:` images (they would load in `none` mode, which has no CSP, and break the CSP otherwise).
 * The sanitised nodes are inserted as they are, never serialised and parsed again.
 */

const TAGS = [
  "p", "br", "hr", "strong", "em", "b", "i", "u", "s", "del", "ins", "mark", "small", "sub", "sup", "code", "pre", "kbd", "samp", "var", "abbr", "cite", "q",
  "blockquote", "ul", "ol", "li", "dl", "dt", "dd", "a", "img", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption",
  "details", "summary", "span", "div", "figure", "figcaption", "input",
];
const ATTRS = ["href", "src", "alt", "title", "colspan", "rowspan", "align", "start", "type", "checked", "disabled", "open", "class"];
/** Everything a URL attribute may hold before our own policy runs: a refusal of `javascript:`, `data:`, `file:` … early, relative references pass. */
const URI = /^(?:https?:|mailto:|#|[^a-z]|[a-z+.-]+(?:[^a-z+.:-]|$))/i;
const LANG_CLASS = /^language-[\w+#.-]{1,32}$/;

let purify: ReturnType<typeof DOMPurify> | null = null;
/** A private DOMPurify instance: its hooks never touch the sanitiser used for language-server documentation (lib/sanitize.ts). */
function sanitizer() {
  if (purify) return purify;
  const p = DOMPurify(window);
  p.addHook("afterSanitizeAttributes", (node) => {
    const el = node as Element;
    // the only class that survives is the language of a fenced code block
    const cls = el.getAttribute?.("class");
    if (cls !== null && cls !== undefined && !(el.nodeName === "CODE" && LANG_CLASS.test(cls))) el.removeAttribute("class");
    if (el.nodeName === "INPUT") {
      // a task-list checkbox, nothing else: no name, value, form, formaction, text field …
      const checked = el.hasAttribute("checked");
      for (const a of [...el.getAttributeNames()]) el.removeAttribute(a);
      el.setAttribute("type", "checkbox");
      el.setAttribute("disabled", "");
      if (checked) el.setAttribute("checked", "");
    }
    if (el.nodeName !== "A" && el.nodeName !== "IMG") { el.removeAttribute?.("href"); el.removeAttribute?.("src"); }
  });
  purify = p;
  return p;
}

const marked = new Marked({ gfm: true, breaks: false, async: false });

export interface Block {
  /** The source text of the block (also its cache key). */
  raw: string;
  /** 1-based line of the block's first character in the note. */
  line: number;
  token: Token;
}

/** The top-level blocks of a note, with the line each starts on. Blank-line and definition tokens render to nothing and are kept out. */
export function blocksOf(text: string): Block[] {
  const tokens = marked.lexer(text);
  const out: Block[] = [];
  let line = 1;
  for (const token of tokens) {
    if (token.type !== "space" && token.type !== "def") {
      // a block's own leading blank lines belong to the previous token; its text starts at its first non-blank character
      const lead = /^\n*/.exec(token.raw)![0].length;
      out.push({ raw: token.raw, line: line + lead, token });
    }
    for (let i = token.raw.indexOf("\n"); i >= 0; i = token.raw.indexOf("\n", i + 1)) line++;
  }
  return out;
}

export interface RenderContext {
  projectId: string;
  /** The note's own path: relative links and images resolve against its folder. */
  path: string;
  /** What exists at a project path. Text files and assets only. */
  lookup(path: string): { type: "file" | "asset"; updatedAt?: number } | undefined;
}

/** `?file=` form of a project path: where a middle click or "copy link address" lands (the app opens that file). */
export const fileHref = (path: string) => `?file=${encodeURIComponent(path)}`;

/** Render one block to sanitised, policy-checked DOM nodes. */
export function renderBlock(block: Block, ctx: RenderContext): Node[] {
  const html = marked.parser([block.token]);
  const frag = sanitizer().sanitize(html, {
    ALLOWED_TAGS: TAGS, ALLOWED_ATTR: ATTRS, ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false, ALLOW_UNKNOWN_PROTOCOLS: false, ALLOWED_URI_REGEXP: URI,
    FORBID_TAGS: ["script", "style", "iframe", "frame", "object", "embed", "form", "textarea", "select", "button", "svg", "math", "link", "meta", "base", "video", "audio", "source", "template", "noscript", "dialog"],
    FORBID_ATTR: ["style", "id", "name", "srcset", "action", "formaction", "xlink:href", "form"],
    KEEP_CONTENT: true, RETURN_DOM_FRAGMENT: true, RETURN_TRUSTED_TYPE: false,
  }) as unknown as DocumentFragment;
  applyPolicy(frag, ctx);
  return [...frag.childNodes];
}

function applyPolicy(root: DocumentFragment, ctx: RenderContext) {
  for (const a of root.querySelectorAll("a")) {
    const href = a.getAttribute("href");
    a.removeAttribute("href");
    a.removeAttribute("target");
    a.removeAttribute("rel");
    const t = href ? resolveTarget(href, ctx.path) : null;
    if (!t) { a.classList.add("is-dead"); if (href) a.title = "This link is not allowed"; continue; }
    if (t.type === "external") { a.href = t.href; a.target = "_blank"; a.rel = "noopener noreferrer"; }
    else if (t.type === "anchor") { a.setAttribute("href", `#${encodeURIComponent(t.id)}`); a.dataset.mdAnchor = t.id; }
    else {
      const hit = ctx.lookup(t.path);
      if (!hit) { a.classList.add("is-dead"); a.title = `${t.path} does not exist`; }
      else if (hit.type === "file") { a.setAttribute("href", fileHref(t.path)); a.dataset.mdFile = t.path; a.title = t.path; }
      else { a.href = assetUrl(ctx.projectId, t.path); a.target = "_blank"; a.rel = "noopener noreferrer"; a.title = t.path; }
    }
  }
  for (const img of root.querySelectorAll("img")) {
    const src = img.getAttribute("src");
    const alt = img.getAttribute("alt") ?? "";
    const t = src ? resolveTarget(src, ctx.path) : null;
    const note = (cls: string, text: string, title: string) => {
      const span = document.createElement(t?.type === "external" ? "a" : "span");
      span.className = cls;
      span.textContent = text;
      span.title = title;
      if (t?.type === "external") { (span as HTMLAnchorElement).href = t.href; (span as HTMLAnchorElement).target = "_blank"; (span as HTMLAnchorElement).rel = "noopener noreferrer"; }
      img.replaceWith(span);
    };
    if (!t) { note("md-img md-img--blocked", alt || "Image", "This image source is not allowed"); continue; }
    if (t.type === "external") { note("md-img md-img--blocked", alt ? `Remote image: ${alt}` : "Remote image", "Remote images are not loaded. Click to open it in a new tab."); continue; }
    if (t.type === "anchor") { note("md-img md-img--blocked", alt || "Image", "This image source is not allowed"); continue; }
    const hit = ctx.lookup(t.path);
    if (!hit || hit.type !== "asset" || !IMAGE_EXTENSIONS.has(extname(t.path))) { note("md-img md-img--missing", alt || t.path, !hit ? `${t.path} does not exist` : `${t.path} is not an image`); continue; }
    img.removeAttribute("srcset");
    img.setAttribute("src", `${assetUrl(ctx.projectId, t.path)}${hit.updatedAt ? `?v=${hit.updatedAt}` : ""}`);
    img.setAttribute("loading", "lazy");
    img.setAttribute("decoding", "async");
    img.removeAttribute("width");
    img.removeAttribute("height");
    img.setAttribute("alt", alt);
  }
}

/** Fenced code: `[language, element]` for every block that names a language. */
export function codeBlocksOf(nodes: Node[]): { lang: string; code: HTMLElement }[] {
  const out: { lang: string; code: HTMLElement }[] = [];
  for (const n of nodes) {
    if (n.nodeType !== 1) continue;
    for (const code of (n as Element).matches("pre > code") ? [n as HTMLElement] : (n as Element).querySelectorAll<HTMLElement>("pre > code")) {
      const lang = /^language-(.+)$/.exec(code.className)?.[1];
      if (lang) out.push({ lang, code });
    }
  }
  return out;
}

/** Whole-note convenience for tests and one-shot use: sanitised nodes of every block, in order. */
export function renderMarkdown(text: string, ctx: RenderContext): HTMLElement {
  const host = document.createElement("div");
  for (const b of blocksOf(text)) for (const n of renderBlock(b, ctx)) host.append(n);
  return host;
}
