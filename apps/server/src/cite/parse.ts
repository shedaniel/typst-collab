/**
 * Citation lookup: input classification, response parsers (Crossref JSON, arXiv Atom, Open Library JSON) and BibTeX generation.
 * Pure functions (no I/O) so they can be tested against recorded fixtures.
 */
import type { CiteLookupResult } from "@typst-collab/shared";
import { NotFoundError, ValidationError } from "../core/errors";

export type CiteQuery = { type: "doi"; id: string } | { type: "arxiv"; id: string } | { type: "isbn"; id: string };

export interface Person { family: string; given?: string; literal?: boolean }

/** Source-independent record; `fields` are extra BibTeX fields in output order. */
export interface CiteRecord {
  entryType: string;
  title: string;
  authors: Person[];
  /** Used when there are no authors (edited books). */
  editors?: Person[];
  year?: number;
  fields: [name: string, value: string][];
  /** Fields that must not be escaped (url, doi, eprint). */
  verbatim?: Set<string>;
  source: CiteLookupResult["source"];
}

// --------------------------------------------------------------------------------------------------------- classify

const DOI_RE = /^10\.\d{4,9}\/[^\s"'{}\\^`|]+$/; // SICI DOIs legitimately contain < > ( ) ; :
const ARXIV_NEW = /^\d{4}\.\d{4,5}(?:v\d+)?$/;
const ARXIV_OLD = /^[a-z]+(?:-[a-z]+)*(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?$/;

function isbnValid(s: string): boolean {
  if (/^\d{9}[\dX]$/.test(s)) {
    let sum = 0;
    for (let i = 0; i < 10; i++) sum += (s[i] === "X" ? 10 : Number(s[i])) * (10 - i);
    return sum % 11 === 0;
  }
  if (/^\d{13}$/.test(s)) {
    let sum = 0;
    for (let i = 0; i < 13; i++) sum += Number(s[i]) * (i % 2 ? 3 : 1);
    return sum % 10 === 0;
  }
  return false;
}

function fromArxivPath(path: string): string | null {
  const m = /^\/(?:abs|pdf|html)\/(.+?)(?:\.pdf)?\/?$/.exec(path);
  const id = m ? decodeURIComponent(m[1]!) : "";
  return ARXIV_NEW.test(id) || ARXIV_OLD.test(id) ? id : null;
}

/** Recognize a DOI (plain, `doi:`, doi.org URL), an arXiv id (plain, `arXiv:`, arxiv.org URL) or an ISBN-10/13. Throws ValidationError. */
export function classify(raw: string): CiteQuery {
  let q = (raw ?? "").trim();
  if (!q) throw new ValidationError(`Query "q" is required: a DOI, an arXiv id or URL, or an ISBN`);
  if (q.length > 300) throw new ValidationError("Query is too long");
  if (/^https?:\/\//i.test(q)) {
    let url: URL;
    try { url = new URL(q); } catch { throw new ValidationError("Malformed URL"); }
    const host = url.hostname.toLowerCase();
    if (host === "doi.org" || host === "dx.doi.org" || host === "www.doi.org") {
      q = decodeURIComponent(url.pathname.slice(1));
    } else if (host === "arxiv.org" || host === "www.arxiv.org" || host === "export.arxiv.org") {
      const id = fromArxivPath(url.pathname);
      if (!id) throw new ValidationError("Unrecognized arXiv URL (expected https://arxiv.org/abs/<id>)");
      return { type: "arxiv", id };
    } else {
      throw new ValidationError("Only doi.org and arxiv.org links are supported; paste the DOI, arXiv id or ISBN instead");
    }
  }
  q = q.replace(/^doi:\s*/i, "");
  if (DOI_RE.test(q)) {
    const ax = /^10\.48550\/arxiv\.(.+)$/i.exec(q);
    if (ax && (ARXIV_NEW.test(ax[1]!) || ARXIV_OLD.test(ax[1]!))) return { type: "arxiv", id: ax[1]! };
    return { type: "doi", id: q };
  }
  const ax = q.replace(/^arxiv:\s*/i, "");
  if (ARXIV_NEW.test(ax) || ARXIV_OLD.test(ax)) return { type: "arxiv", id: ax };
  const isbn = q.replace(/^isbn(?:-1[03])?:?\s*/i, "").replace(/[\s-]/g, "").toUpperCase();
  if (/^[\dX]{10}$|^\d{13}$/.test(isbn)) {
    if (!isbnValid(isbn)) throw new ValidationError(`"${q}" looks like an ISBN but its check digit is wrong`);
    return { type: "isbn", id: isbn };
  }
  throw new ValidationError(`Could not recognize "${q.slice(0, 80)}" as a DOI (10.xxxx/...), an arXiv id (e.g. 1706.03762) or an ISBN`);
}

// ---------------------------------------------------------------------------------------------------------- helpers

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Strip HTML/MathML markup (Crossref titles may contain <i>, <sub>, <mml:math>), decode entities, collapse whitespace. */
export const cleanText = (s: unknown): string =>
  typeof s === "string" ? decodeEntities(s.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim() : "";

const first = (v: unknown): string => (Array.isArray(v) ? cleanText(v[0]) : cleanText(v));

/** "Ashish Vaswani" -> {family: "Vaswani", given: "Ashish"}; keeps particles (van, de, von, ...) with the family name. */
export function splitName(full: string): Person {
  const name = cleanText(full);
  if (name.includes(",")) {
    const [family, ...rest] = name.split(",");
    return { family: family!.trim(), given: rest.join(",").trim() || undefined };
  }
  const parts = name.split(" ").filter(Boolean);
  if (parts.length <= 1) return { family: name };
  let i = parts.length - 1;
  if (/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(parts[i]!) && i > 1) i--;
  while (i > 1 && /^(van|von|de|der|den|del|della|di|da|du|la|le|dos|das|ter|ten|bin|al)$/.test(parts[i - 1]!)) i--;
  return { family: parts.slice(i).join(" "), given: parts.slice(0, i).join(" ") };
}

const dedupePeople = (ps: Person[]) => {
  const seen = new Set<string>();
  return ps.filter((p) => {
    const k = `${p.family}|${p.given ?? ""}`.toLowerCase();
    if (!p.family || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

// ---------------------------------------------------------------------------------------------------------- parsers

interface CrossrefPerson { given?: string; family?: string; name?: string; suffix?: string }
const crossrefPeople = (list: unknown): Person[] =>
  dedupePeople(((Array.isArray(list) ? list : []) as CrossrefPerson[]).map((a) =>
    a.family ? { family: cleanText(a.family) + (a.suffix ? ` ${cleanText(a.suffix)}` : ""), given: cleanText(a.given) || undefined } : { family: cleanText(a.name), literal: true },
  ));

const crossrefYear = (m: Record<string, unknown>): number | undefined => {
  for (const k of ["issued", "published-print", "published-online", "published", "created"]) {
    const y = (m[k] as { "date-parts"?: unknown[][] } | undefined)?.["date-parts"]?.[0]?.[0];
    if (typeof y === "number" && y > 0) return y;
  }
  return undefined;
};

const pageRange = (p: string) => p.replace(/\s*[-–—]+\s*/g, "--");

/** `GET https://api.crossref.org/works/<doi>` response body. */
export function parseCrossref(body: unknown): CiteRecord {
  const m = (body as { message?: Record<string, unknown> } | null)?.message;
  if (!m || typeof m !== "object") throw new NotFoundError("Crossref returned no record");
  const title = [first(m.title), first(m.subtitle)].filter(Boolean).join(": ") || "Untitled";
  const container = first(m["container-title"]);
  const publisher = cleanText(m.publisher);
  const type = String(m.type ?? "");
  const fields: [string, string][] = [];
  let entryType = "misc";
  const add = (k: string, v: unknown) => { const s = cleanText(v); if (s) fields.push([k, s]); };
  switch (type) {
    case "journal-article":
      entryType = "article"; add("journal", container); break;
    case "proceedings-article":
      entryType = "inproceedings"; add("booktitle", container); break;
    case "book-chapter": case "book-section": case "book-part": case "reference-entry":
      entryType = "incollection"; add("booktitle", container); break;
    case "book": case "monograph": case "edited-book": case "reference-book": case "book-set":
      entryType = "book"; break;
    case "dissertation":
      entryType = "phdthesis"; add("school", (m.institution as { name?: string }[] | undefined)?.[0]?.name ?? publisher); break;
    case "report": case "report-component":
      entryType = "techreport"; add("institution", publisher); break;
    default:
      if (container) add("howpublished", container);
  }
  add("volume", m.volume);
  add("number", m.issue);
  if (typeof m.page === "string") add("pages", pageRange(m.page));
  if (publisher && !["phdthesis", "techreport"].includes(entryType)) add("publisher", publisher);
  if (entryType === "book" && Array.isArray(m.ISBN) && m.ISBN[0]) add("isbn", m.ISBN[0]);
  if (typeof m.DOI === "string") fields.push(["doi", m.DOI]);
  const authors = crossrefPeople(m.author);
  const editors = crossrefPeople(m.editor);
  return { entryType, title, authors, editors: authors.length ? undefined : editors, year: crossrefYear(m), fields, verbatim: new Set(["doi", "url"]), source: "crossref" };
}

const tag = (xml: string, name: string): string | undefined => new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml)?.[1];

/** `GET https://export.arxiv.org/api/query?id_list=<id>` Atom feed. */
export function parseArxiv(xml: string, id: string): CiteRecord {
  const entry = /<entry>([\s\S]*?)<\/entry>/.exec(xml)?.[1];
  const entryId = entry ? cleanText(tag(entry, "id")) : "";
  if (!entry || !entryId || /\/api\/errors/.test(entryId)) throw new NotFoundError(`No arXiv paper with id ${id}`);
  const title = cleanText(tag(entry, "title"));
  if (!title) throw new NotFoundError(`No arXiv paper with id ${id}`);
  const authors = dedupePeople([...entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/g)].map((m) => splitName(m[1]!)));
  const year = Number(/^(\d{4})/.exec(cleanText(tag(entry, "published")))?.[1]) || undefined;
  const base = (/abs\/(.+?)(?:v\d+)?$/.exec(entryId)?.[1] ?? id.replace(/v\d+$/, "")).trim();
  const primary = /<arxiv:primary_category[^>]*term="([^"]+)"/.exec(entry)?.[1];
  const doi = cleanText(tag(entry, "arxiv:doi"));
  const journalRef = cleanText(tag(entry, "arxiv:journal_ref"));
  const fields: [string, string][] = [["eprint", base], ["archivePrefix", "arXiv"]];
  if (primary) fields.push(["primaryClass", primary]);
  if (journalRef) fields.push(["note", journalRef]);
  if (doi) fields.push(["doi", doi]);
  fields.push(["url", `https://arxiv.org/abs/${base}`]);
  return { entryType: "misc", title, authors, year, fields, verbatim: new Set(["eprint", "doi", "url", "primaryClass", "archivePrefix"]), source: "arxiv" };
}

/** `GET https://openlibrary.org/api/books?bibkeys=ISBN:<isbn>&format=json&jscmd=data`. */
export function parseOpenLibrary(body: unknown, isbn: string): CiteRecord {
  const rec = (body as Record<string, Record<string, unknown>> | null)?.[`ISBN:${isbn}`];
  if (!rec || typeof rec !== "object") throw new NotFoundError(`No Open Library record for ISBN ${isbn}`);
  const title = [cleanText(rec.title), cleanText(rec.subtitle)].filter(Boolean).join(": ") || "Untitled";
  const authors = dedupePeople(((rec.authors as { name?: string }[] | undefined) ?? []).map((a) => splitName(a.name ?? "")));
  const year = Number(/(\d{4})/.exec(cleanText(rec.publish_date))?.[1]) || undefined;
  const fields: [string, string][] = [];
  const publisher = cleanText((rec.publishers as { name?: string }[] | undefined)?.[0]?.name);
  const place = cleanText((rec.publish_places as { name?: string }[] | undefined)?.[0]?.name);
  if (publisher) fields.push(["publisher", publisher]);
  if (place) fields.push(["address", place]);
  fields.push(["isbn", isbn]);
  return { entryType: "book", title, authors, year, fields, verbatim: new Set(["isbn"]), source: "openlibrary" };
}

// ---------------------------------------------------------------------------------------------------------- bibtex

const SPECIAL: Record<string, string> = {
  "\\": "\\textbackslash{}", "{": "\\{", "}": "\\}", "&": "\\&", "%": "\\%", "$": "\\$", "#": "\\#", _: "\\_", "~": "\\textasciitilde{}", "^": "\\textasciicircum{}",
};
/** Escape a value for a brace-delimited BibTeX field. */
export const escapeBibtex = (s: string) => s.replace(/[\\{}&%$#_~^]/g, (c) => SPECIAL[c]!);
const verbatimValue = (s: string) => s.replace(/[{}\s]/g, "");

const STOP = new Set([
  "a", "an", "the", "on", "of", "in", "for", "and", "to", "with", "towards", "toward", "from", "by", "at", "is", "are", "via", "about", "into", "using", "do", "does",
  "der", "die", "das", "le", "la", "les", "un", "une", "el", "los",
]);
const ascii = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss").replace(/[æ]/gi, "ae").replace(/[ø]/gi, "o").replace(/ł/gi, "l").toLowerCase();

/** `smith2021attention`: first author's family name + year + first significant title word (ASCII, lowercase). */
export function citeKey(rec: Pick<CiteRecord, "authors" | "editors" | "year" | "title">): string {
  const who = rec.authors[0] ?? rec.editors?.[0];
  const family = who ? ascii(who.literal ? who.family.split(/\s+/)[0]! : who.family).replace(/[^a-z]/g, "") : "";
  const word = ascii(rec.title).split(/[^a-z0-9]+/).find((w) => w.length > 1 && !STOP.has(w)) ?? "";
  return `${family || "anon"}${rec.year ?? ""}${word}`.slice(0, 60);
}

/** Make `key` unique among `taken` (case-insensitive, like BibTeX): smith2021attention, smith2021attentionb, ... */
export function uniqueKey(key: string, taken: Iterable<string>): string {
  const set = new Set([...taken].map((k) => k.toLowerCase()));
  if (!set.has(key.toLowerCase())) return key;
  for (let i = 1; ; i++) {
    const suffix = i < 26 ? String.fromCharCode(97 + i) : String(i + 1);
    if (!set.has(`${key}${suffix}`.toLowerCase())) return `${key}${suffix}`;
  }
}

/** Cite keys of every entry in a .bib file. */
export const bibKeys = (bib: string): string[] => [...bib.matchAll(/@\s*(\w+)\s*[{(]\s*([^,\s{}()]+)\s*,/g)].filter((m) => !/^(comment|string|preamble)$/i.test(m[1]!)).map((m) => m[2]!);

const person = (p: Person) => (p.literal ? `{${escapeBibtex(p.family)}}` : [p.family, p.given].filter(Boolean).map((s) => escapeBibtex(s!)).join(", "));

export function toBibtex(rec: CiteRecord, key: string): string {
  const rows: [string, string][] = [["title", escapeBibtex(rec.title)]];
  if (rec.authors.length) rows.push(["author", rec.authors.map(person).join(" and ")]);
  else if (rec.editors?.length) rows.push(["editor", rec.editors.map(person).join(" and ")]);
  for (const [k, v] of rec.fields) {
    if (k !== "journal" && k !== "booktitle") continue;
    rows.push([k, escapeBibtex(v)]);
  }
  if (rec.year) rows.push(["year", String(rec.year)]);
  for (const [k, v] of rec.fields) {
    if (k === "journal" || k === "booktitle") continue;
    rows.push([k, rec.verbatim?.has(k) ? verbatimValue(v) : escapeBibtex(v)]);
  }
  const width = Math.max(...rows.map(([k]) => k.length));
  return `@${rec.entryType}{${key},\n${rows.map(([k, v]) => `  ${k.padEnd(width)} = {${v}}`).join(",\n")}\n}\n`;
}

export function toResult(rec: CiteRecord, taken: Iterable<string> = []): CiteLookupResult {
  const key = uniqueKey(citeKey(rec), taken);
  const people = rec.authors.length ? rec.authors : (rec.editors ?? []);
  return {
    bibtex: toBibtex(rec, key),
    key,
    title: rec.title,
    authors: people.map((p) => (p.literal || !p.given ? p.family : `${p.given} ${p.family}`)),
    ...(rec.year ? { year: rec.year } : {}),
    source: rec.source,
  };
}
