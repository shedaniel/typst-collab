import * as Y from "yjs";
import { type Author, type Run, SERVER_AUTHOR, computeRuns, runIndexAt } from "../authorship/attribution";
import { wordSpans, type CountOptions } from "./count";

/**
 * Who wrote the words. A word belongs to the author who wrote the MAJORITY of its characters; on a tie, to the author of its
 * first character. (So a word edited by two people is counted once, for whoever wrote most of it.) The words are exactly the
 * ones the word count counts (`wordSpans`), so shares always add up to the total. Deleted text is not attributed (only live text
 * carries an author), and text a person re-inserts (restore, move, paste) counts for them.
 */
export const UNKNOWN_AUTHOR: Author = { key: "~unknown", name: "Unknown", color: "#a1a1aa", icon: "otter", kind: "server" };

/** Words per Yjs client id for one file's text and its authored runs. Client -1 = text with no attribution at all. */
export function wordsByClient(text: string, runs: readonly Run[], path: string, opts: CountOptions): Record<number, number> {
  const out: Record<number, number> = {};
  const spans = wordSpans(text, path, opts);
  for (const sp of spans) {
    const tally = new Map<number, number>();
    let first = -2;
    for (let k = runIndexAt(runs as Run[], sp.from); k < runs.length && runs[k]!.from < sp.to; k++) {
      const r = runs[k]!;
      const n = Math.min(r.to, sp.to) - Math.max(r.from, sp.from);
      if (n <= 0) continue;
      if (first === -2) first = r.client; // the author of the first character wins a tie
      tally.set(r.client, (tally.get(r.client) ?? 0) + n);
    }
    let best = first === -2 ? -1 : first, bestN = tally.get(best) ?? 0;
    for (const [c, n] of tally) if (n > bestN) { best = c; bestN = n; }
    out[best] = (out[best] ?? 0) + 1;
  }
  return out;
}

/** Convenience for a live Y.Text: attributes with the current authored runs. */
export function wordsByClientOf(ytext: Y.Text, path: string, opts: CountOptions): Record<number, number> {
  return wordsByClient(ytext.toString(), computeRuns(ytext), path, opts);
}

export interface AuthorShare { key: string; author: Author; words: number; /** 0..1 of the scope's total words */ share: number }

/** Sum clients into authors (many sessions, one author id) with the CURRENT names and colours, largest first. */
export function aggregateShares(perClient: Iterable<Record<number, number>>, resolve: (client: number) => Author, mapUnknown?: (a: Author) => Author): { total: number; rows: AuthorShare[] } {
  const byAuthor = new Map<string, { author: Author; words: number }>();
  let total = 0;
  for (const rec of perClient) {
    for (const [c, n] of Object.entries(rec)) {
      const client = Number(c);
      const author = client === -1 ? (mapUnknown ? mapUnknown(UNKNOWN_AUTHOR) : UNKNOWN_AUTHOR) : resolve(client);
      const e = byAuthor.get(author.key) ?? { author, words: 0 };
      e.words += n;
      byAuthor.set(author.key, e);
      total += n;
    }
  }
  const rows = [...byAuthor.values()].sort((a, b) => b.words - a.words || a.author.name.localeCompare(b.author.name)).map((e) => ({ key: e.author.key, author: e.author, words: e.words, share: total ? e.words / total : 0 }));
  return { total, rows };
}

/** "62%", "<1%" for a sliver, never "0%" for someone who wrote something. */
export const formatShare = (share: number) => (share > 0 && share < 0.005 ? "<1%" : `${Math.round(share * 100)}%`);

/** Top rows (default 5) and the remainder folded into one "N others" row. */
export function foldOthers(rows: AuthorShare[], keep = 5): { top: AuthorShare[]; others: AuthorShare[] } {
  return rows.length <= keep + 1 ? { top: rows, others: [] } : { top: rows.slice(0, keep), others: rows.slice(keep) };
}

export { SERVER_AUTHOR };
