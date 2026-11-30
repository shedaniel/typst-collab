import * as Y from "yjs";
import { getFiles } from "@typst-collab/shared";

/**
 * What this tab typed lately, per file. When the owner is out of space the server applies an edit that adds text and removes it
 * again in the same transaction (docs/AUTH.md, P3), so the text vanishes from the editor within a second. The banner can then offer
 * to copy it, so a paragraph is not lost to a quota. Memory only, never persisted, bounded.
 */
interface Entry { at: number; path: string; text: string }
const MAX_CHARS = 20_000;
let ring: Entry[] = [];

export function watchTyping(doc: Y.Doc): () => void {
  const files = getFiles(doc);
  const onDeep = (events: Y.YEvent<Y.AbstractType<unknown>>[], tr: Y.Transaction) => {
    if (!tr.local) return;
    for (const ev of events) {
      if (!(ev.target instanceof Y.Text)) continue;
      const path = String(ev.path[0] ?? "");
      for (const op of ev.delta) if (typeof op.insert === "string" && op.insert) ring.push({ at: Date.now(), path, text: op.insert });
    }
    let total = 0; for (let i = ring.length - 1; i >= 0; i--) { total += ring[i]!.text.length; if (total > MAX_CHARS) { ring = ring.slice(i + 1); break; } }
  };
  files.observeDeep(onDeep as never);
  return () => { files.unobserveDeep(onDeep as never); ring = []; };
}

/** The text typed in the last `ms`, grouped by file, in typing order ("" when nothing). */
export function typedSince(ms: number, now = Date.now()): string {
  const by = new Map<string, string>();
  for (const e of ring) if (now - e.at <= ms) by.set(e.path, (by.get(e.path) ?? "") + e.text);
  return [...by.entries()].map(([path, text]) => (by.size > 1 ? `${path}:\n${text}` : text)).join("\n\n");
}
export const forgetTyping = () => { ring = []; };
