import { hoverTooltip, type EditorView, type Tooltip } from "@codemirror/view";
import { currentSession } from "~/features/collab/current";
import { useUi } from "~/lib/uiStore";
import { useLsp } from "~/features/editor/lsp/store";
import { bibIndexFor, type RefItem } from "./bibIndex";
import { revealItem } from "./bibUi";
import { referenceParts, typeLabel } from "./format";
import { findCitations } from "./usage";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

/** The reference card, as plain DOM (CodeMirror tooltips live outside React). Styled like ui/HoverCard. */
function card(items: RefItem[], uses: number, compact: boolean): HTMLElement {
  const it = items[0]!;
  const p = referenceParts(it);
  const root = el("div", "hcard__body bib-hover");
  const head = el("div", "bib-hover__head");
  head.append(el("code", "bib-hover__key", it.key), el("span", "badge", typeLabel(it.type)));
  root.append(head);
  if (!compact) {
    root.append(el("div", "bib-hover__title", p.title));
    const who = [p.authors, p.year && `(${p.year})`].filter(Boolean).join(" ");
    if (who) root.append(el("div", "bib-hover__meta", who));
    if (p.venue) root.append(el("div", "bib-hover__venue", [p.venue, p.details].filter(Boolean).join(", ")));
  } else root.classList.add("is-compact");
  const foot = el("div", "bib-hover__foot");
  if (p.doi || p.url) {
    const a = el("a", "bib-ref__link", p.doi ? `doi:${p.doi}` : p.url.replace(/^https?:\/\//, "")) as HTMLAnchorElement;
    a.href = p.doi ? `https://doi.org/${p.doi}` : p.url;
    a.target = "_blank";
    a.rel = "noreferrer noopener";
    foot.append(a);
  }
  const show = el("button", "bib-hover__show", "Show in bibliography") as HTMLButtonElement;
  show.type = "button";
  show.addEventListener("mousedown", (e) => e.preventDefault());
  show.addEventListener("click", () => { useUi.getState().set("sidebarOpen", true); useUi.getState().set("sidebarTab", "bibliography"); revealItem(it); });
  foot.append(el("span", "bib-hover__uses", `${uses} citation${uses === 1 ? "" : "s"}${items.length > 1 ? ` · in ${items.length} files` : ` · ${it.path.split("/").pop()}`}`), show);
  root.append(foot);
  return root;
}

/**
 * Hover card for `@key` / `cite(<key>)` with the formatted reference. Only for keys found in the project's
 * bibliographies; unknown keys are the language server's business (it reports them as diagnostics).
 */
export const citationHover = hoverTooltip((view: EditorView, pos: number): Tooltip | null => {
  const session = currentSession.get();
  if (!session) return null;
  const line = view.state.doc.lineAt(pos);
  const use = findCitations("", line.text).find((u) => line.from + u.syntaxFrom <= pos && pos <= line.from + u.syntaxTo);
  if (!use) return null;
  const snap = bibIndexFor(session.doc).get();
  const items = snap.byKey.get(use.key);
  if (!items?.length) return null;
  return {
    pos: line.from + use.syntaxFrom, end: line.from + use.syntaxTo, above: true,
    // tinymist already renders the formatted reference in its own hover (same tooltip) once the document has a
    // bibliography; then this card only adds what the language server can't: usage count, file, links and a jump.
    create: () => ({ dom: card(items, snap.usesByKey.get(use.key)?.length ?? 0, useLsp.getState().status === "ready" && snap.hasBibliography) }),
  };
}, { hoverTime: 350 });
