import DOMPurify from "dompurify";

/**
 * Hover and completion documentation comes from the language server as markdown, rendered to HTML by the LSP client. It is
 * untrusted: the server reads the project's files, which any editor can write, and there is no CSP in `none` mode. Everything goes
 * through DOMPurify with a strict allowlist: formatting tags only, no scripts, no event handlers, no style or class attributes, no
 * images, and links limited to http(s), mailto and in-page anchors (so `javascript:` and `data:` URLs are refused), opened in a new tab
 * without a referrer or opener.
 */
const TAGS = ["p", "br", "hr", "strong", "em", "b", "i", "u", "s", "del", "code", "pre", "kbd", "sub", "sup", "blockquote", "ul", "ol", "li", "a", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "th", "td", "span", "div"];
const URI = /^(?:https?:|mailto:|#)/i;

let hooked = false;
function setup() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.nodeName === "A") {
      const href = node.getAttribute("href");
      if (href && URI.test(href) && !href.startsWith("#")) { node.setAttribute("target", "_blank"); node.setAttribute("rel", "noopener noreferrer"); }
      else { node.removeAttribute("target"); node.removeAttribute("rel"); if (href && !href.startsWith("#")) node.removeAttribute("href"); }
    }
  });
}

export function sanitizeHtml(html: string): string {
  setup();
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: TAGS,
    ALLOWED_ATTR: ["href", "title", "colspan", "rowspan", "align"],
    ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false, ALLOW_UNKNOWN_PROTOCOLS: false,
    ALLOWED_URI_REGEXP: URI, ADD_URI_SAFE_ATTR: ["colspan", "rowspan", "align", "title"], // (a custom URI pattern is applied to every attribute value unless it is listed here)
    FORBID_ATTR: ["style", "class", "id", "name", "srcset", "src", "action", "formaction", "xlink:href"],
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "input", "button", "textarea", "select", "img", "svg", "math", "link", "meta", "base", "video", "audio", "source"],
    KEEP_CONTENT: true, RETURN_TRUSTED_TYPE: false,
  }) as string;
}

/**
 * In-place pass over DOM we built from the preview renderer's text layer: no scripts or handlers whatever the document contains. Keeps
 * `class`, `style`, `data-*` and the safe `href`s the layer needs.
 */
export function sanitizeLayer(el: HTMLElement): void {
  DOMPurify.sanitize(el, { IN_PLACE: true, ADD_ATTR: ["target"], ALLOW_DATA_ATTR: true, FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "svg", "math"], ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#)/i });
}
