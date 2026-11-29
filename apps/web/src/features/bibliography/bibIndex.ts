import type * as Y from "yjs";
import { getFiles } from "@typst-collab/shared";
import { entryYear, fieldValue, parseBibtex, parseNames, toPlain, type BibEntry, type ParsedBib } from "./bibtex";
import { parseHayagriva, type HayagrivaEntry } from "./hayagriva";
import { findCitations, hasBibliographyCall, type CitationUse } from "./usage";

/** One reference, from a .bib entry or a Hayagriva entry, normalised for display. */
export interface RefItem {
  key: string;
  path: string;
  format: "bibtex" | "hayagriva";
  type: string;
  title: string;
  /** Family names. */
  authors: string[];
  year: string;
  venue: string;
  doi: string;
  url: string;
  /** 1-based line of the entry. */
  line: number;
  /** Position in its file (for the "recently added" sort: later = newer). */
  order: number;
  entry: BibEntry | null;
}

export interface BibSnapshot {
  bibFiles: string[];
  yamlFiles: string[];
  items: RefItem[];
  byKey: Map<string, RefItem[]>;
  uses: CitationUse[];
  usesByKey: Map<string, CitationUse[]>;
  /** Paths named in `#bibliography(...)` calls, and whether there is any call at all. */
  hasBibliography: boolean;
  bibliographyPaths: string[];
  errors: { path: string; message: string; line: number }[];
}

const isBib = (p: string) => /\.bib$/i.test(p);
const isYaml = (p: string) => /\.ya?ml$/i.test(p);
const isTyp = (p: string) => /\.typ$/i.test(p);

const lineAt = (src: string, offset: number) => { let n = 1; for (let i = 0; i < offset && i < src.length; i++) if (src.charCodeAt(i) === 10) n++; return n; };

/** Line numbers for increasing offsets in one pass. */
function linesFor(src: string, offsets: number[]): number[] {
  const out: number[] = [];
  let line = 1, i = 0;
  for (const o of offsets) { for (; i < o && i < src.length; i++) if (src.charCodeAt(i) === 10) line++; out.push(line); }
  return out;
}

export function venueOf(e: BibEntry): string {
  for (const f of ["journaltitle", "journal", "booktitle", "publisher", "institution", "school", "organization", "howpublished", "eprinttype"]) {
    const v = toPlain(fieldValue(e, f));
    if (v) return f === "eprinttype" ? `${v} ${toPlain(fieldValue(e, "eprint"))}`.trim() : v;
  }
  if (/^arxiv$/i.test(fieldValue(e, "archiveprefix"))) return `arXiv ${toPlain(fieldValue(e, "eprint"))}`.trim();
  return "";
}

function fromBib(path: string, src: string, p: ParsedBib): RefItem[] {
  const lines = linesFor(src, p.entries.map((e) => e.range.from));
  return p.entries.map((e, i) => ({
    key: e.key, path, format: "bibtex", type: e.type.toLowerCase(), title: toPlain(fieldValue(e, "title")),
    authors: parseNames(fieldValue(e, "author") || fieldValue(e, "editor")).map((x) => x.family), year: entryYear(e), venue: venueOf(e),
    doi: toPlain(fieldValue(e, "doi")).replace(/^https?:\/\/(dx\.)?doi\.org\//i, ""), url: fieldValue(e, "url").trim(), line: lines[i]!, order: i, entry: e,
  }));
}

function fromYaml(path: string, list: HayagrivaEntry[]): RefItem[] {
  return list.map((h, i) => ({
    key: h.key, path, format: "hayagriva", type: h.type.toLowerCase(), title: h.title, authors: h.authors, year: /\d{4}/.exec(h.date)?.[0] ?? "",
    venue: h.venue, doi: h.doi, url: h.url, line: h.line, order: i, entry: null,
  }));
}

/**
 * Live, lazily recomputed index of the project's bibliographies and citation uses. Parsing results are cached per
 * file text, so a keystroke in one file re-parses only that file.
 */
export class BibIndex {
  private snap: BibSnapshot | null = null;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private bibCache = new Map<string, { text: string; parsed: ParsedBib; items: RefItem[] }>();
  private yamlCache = new Map<string, { text: string; items: RefItem[] }>();
  private typCache = new Map<string, { text: string; uses: CitationUse[]; hasBib: boolean; bibPaths: string[] }>();
  private files: Y.Map<Y.Text>;
  private onChange = () => {
    this.snap = null;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.listeners.forEach((l) => l()), 250);
  };

  constructor(doc: Y.Doc) {
    this.files = getFiles(doc);
    this.files.observeDeep(this.onChange);
  }

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };

  get = (): BibSnapshot => (this.snap ??= this.compute());

  /** Parsed .bib file (cached). */
  parsed(path: string): ParsedBib | null {
    this.get();
    return this.bibCache.get(path)?.parsed ?? null;
  }

  private compute(): BibSnapshot {
    const snap: BibSnapshot = { bibFiles: [], yamlFiles: [], items: [], byKey: new Map(), uses: [], usesByKey: new Map(), hasBibliography: false, bibliographyPaths: [], errors: [] };
    const seen = new Set<string>();
    this.files.forEach((yt, path) => {
      seen.add(path);
      if (isBib(path)) {
        const text = yt.toString();
        let c = this.bibCache.get(path);
        if (!c || c.text !== text) { const parsed = parseBibtex(text); c = { text, parsed, items: fromBib(path, text, parsed) }; this.bibCache.set(path, c); }
        snap.bibFiles.push(path);
        snap.items.push(...c.items);
        for (const e of c.parsed.errors) snap.errors.push({ path, message: e.message, line: lineAt(text, e.at) });
      } else if (isYaml(path)) {
        const text = yt.toString();
        let c = this.yamlCache.get(path);
        if (!c || c.text !== text) { c = { text, items: fromYaml(path, parseHayagriva(text)) }; this.yamlCache.set(path, c); }
        // only YAML files that look like Hayagriva (entries with a type) count as bibliographies
        if (c.items.length && c.items.filter((x) => x.type).length >= Math.ceil(c.items.length / 2)) { snap.yamlFiles.push(path); snap.items.push(...c.items); }
      } else if (isTyp(path)) {
        const text = yt.toString();
        let c = this.typCache.get(path);
        if (!c || c.text !== text) {
          const bibPaths = [...text.matchAll(/\bbibliography\(\s*(?:\(\s*)?"([^"]+)"/g)].map((m) => m[1]!);
          c = { text, uses: findCitations(path, text), hasBib: hasBibliographyCall(text), bibPaths };
          this.typCache.set(path, c);
        }
        snap.uses.push(...c.uses);
        if (c.hasBib) { snap.hasBibliography = true; snap.bibliographyPaths.push(...c.bibPaths); }
      }
    });
    for (const m of [this.bibCache, this.yamlCache, this.typCache] as Map<string, unknown>[]) for (const k of m.keys()) if (!seen.has(k)) m.delete(k);
    snap.bibFiles.sort();
    for (const it of snap.items) { const l = snap.byKey.get(it.key) ?? []; l.push(it); snap.byKey.set(it.key, l); }
    for (const u of snap.uses) { if (!snap.byKey.has(u.key)) continue; const l = snap.usesByKey.get(u.key) ?? []; l.push(u); snap.usesByKey.set(u.key, l); }
    return snap;
  }

  destroy() { this.files.unobserveDeep(this.onChange); clearTimeout(this.timer); this.listeners.clear(); }
}

const indexes = new WeakMap<Y.Doc, BibIndex>();
export const bibIndexFor = (doc: Y.Doc) => { let i = indexes.get(doc); if (!i) { i = new BibIndex(doc); indexes.set(doc, i); } return i; };

/** "Vaswani, Shazeer & Parmar (2017)". */
export function shortCitation(it: RefItem): string {
  const a = it.authors;
  const who = a.length > 3 ? `${a[0]} et al.` : a.length > 1 ? `${a.slice(0, -1).join(", ")} & ${a[a.length - 1]}` : a[0] ?? "";
  return [who, it.year && `(${it.year})`].filter(Boolean).join(" ");
}
