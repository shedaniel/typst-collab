import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { classHighlighter, highlightTree } from "@lezer/highlight";

const MAX_CHARS = 40_000;
const loaded = new Map<string, Promise<LanguageDescription | null>>();

/** The language of a fenced block (`js`, `python`, `rust` …), loaded on first use; it is the same data the editor uses for code in Markdown. */
function describe(lang: string) {
  let p = loaded.get(lang);
  if (!p) {
    const d = LanguageDescription.matchLanguageName(languages, lang, true);
    p = d ? d.load().then(() => d, () => null) : Promise.resolve(null);
    loaded.set(lang, p);
  }
  return p;
}

/** Highlighted children for a code element (spans with `tok-*` classes, built from text nodes: no HTML parsing), or null when the language is unknown. */
export async function highlightedNodes(code: string, lang: string): Promise<Node[] | null> {
  if (code.length > MAX_CHARS) return null;
  const d = await describe(lang);
  const support = d?.support;
  if (!support) return null;
  const tree = support.language.parser.parse(code);
  const out: Node[] = [];
  let at = 0;
  const text = (to: number) => { if (to > at) out.push(document.createTextNode(code.slice(at, to))); at = to; };
  highlightTree(tree, classHighlighter, (from, to, classes) => {
    text(from);
    const span = document.createElement("span");
    span.className = classes;
    span.textContent = code.slice(from, to);
    out.push(span);
    at = to;
  });
  text(code.length);
  return out;
}

/** Highlight `<pre><code class="language-x">` in place once the language has loaded. Safe to call repeatedly: a highlighted block is skipped. */
export function highlightBlock(code: HTMLElement, lang: string, then?: () => void) {
  if (code.dataset.hl) return;
  code.dataset.hl = "pending";
  const text = code.textContent ?? "";
  void highlightedNodes(text, lang).then((nodes) => {
    if (!nodes || (code.textContent ?? "") !== text) { code.dataset.hl = "no"; return; }
    code.replaceChildren(...nodes);
    code.dataset.hl = "yes";
    then?.();
  });
}
