import type { Completion, CompletionContext, CompletionResult, CompletionSource } from "@codemirror/autocomplete";
import { useLsp } from "~/features/editor/lsp/store";
import { allItems, searchItems, type PaletteItem } from "./catalog";
import { isMathAt } from "./insert";

/**
 * Completion the language server does not give:
 *  - `:shortcode` (GitHub/Slack style) in markup and math → `#emoji.name` / `$sym$`, with the glyph in the list;
 *    tinymist has no notion of these.
 *  - `sym.` / `emoji.` member completion with glyphs while the language server is not connected (tinymist covers
 *    these itself when it is, so we stay out of the way then to avoid duplicates).
 */
const toOption = (item: PaletteItem, apply: string, boost = 0): Completion => ({
  label: item.kind === "emoji" ? `:${item.name}:` : item.name,
  displayLabel: `${item.glyph}  ${item.kind === "emoji" ? `:${item.name}:` : item.name}`,
  detail: item.code,
  info: item.latex,
  type: item.kind === "emoji" ? "text" : "constant",
  apply,
  boost,
});

export const symbolCompletionSource: CompletionSource = (ctx: CompletionContext): CompletionResult | null => {
  const member = ctx.matchBefore(/(?:#?)(sym|emoji)\.[\w.]*$/);
  if (member && useLsp.getState().status !== "ready") {
    const ns = /(sym|emoji)\./.exec(member.text)![1]!;
    const from = member.from + member.text.indexOf(".") + 1;
    const items = allItems().filter((i) => (ns === "emoji" ? i.kind === "emoji" : i.kind === "sym"));
    return {
      from, validFor: /^[\w.]*$/,
      options: items.map((i) => ({ label: i.name, displayLabel: `${i.glyph}  ${i.name}`, detail: i.latex, type: ns === "emoji" ? "text" : "constant" })),
    };
  }
  const short = ctx.matchBefore(/(?:^|[\s([{])(:[a-z][\w.+-]*)$/i);
  if (!short) return null;
  const word = /:([\w.+-]*)$/.exec(short.text)![1]!;
  if (word.length < 2 && !ctx.explicit) return null;
  const from = short.to - word.length - 1;
  const inMath = isMathAt(ctx.state, from);
  // shortcodes are emoji first (`:smile:` is the face, not sym.smile), then symbols
  const found = searchItems(word.replace(/_/g, "."), 80).filter((i) => i.kind !== "template");
  const hits = [...found.filter((i) => i.kind === "emoji"), ...found.filter((i) => i.kind !== "emoji")].slice(0, 60);
  if (!hits.length) return null;
  return {
    from,
    filter: false,
    options: hits.map((i, n) => toOption(i, inMath ? i.math : i.markup, -n)),
  };
};
