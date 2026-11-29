import { fieldValue, parseNames, toPlain } from "./bibtex";
import type { RefItem } from "./bibIndex";

/** A readable reference, split into parts so callers can style the title. */
export interface RefParts { authors: string; year: string; title: string; venue: string; details: string; doi: string; url: string }

export function referenceParts(it: RefItem): RefParts {
  let authors = "";
  if (it.entry) {
    const people = parseNames(fieldValue(it.entry, "author") || fieldValue(it.entry, "editor"));
    const names = people.map((p) => (p.given ? `${p.family}, ${p.given.split(/\s+/).map((g) => (/^[\p{Lu}]/u.test(g) ? `${g[0]}.` : g)).join(" ")}` : p.family));
    authors = names.length > 6 ? `${names.slice(0, 6).join("; ")} et al.` : names.join("; ");
  } else authors = it.authors.join("; ");
  const details: string[] = [];
  if (it.entry) {
    const v = toPlain(fieldValue(it.entry, "volume")), n = toPlain(fieldValue(it.entry, "number")), p = toPlain(fieldValue(it.entry, "pages"));
    if (v) details.push(n ? `${v}(${n})` : v);
    if (p) details.push(/[–-]/.test(p) ? `pp. ${p}` : `p. ${p}`);
  }
  return { authors, year: it.year, title: it.title || "(untitled)", venue: it.venue, details: details.join(", "), doi: it.doi, url: it.url };
}

export const TYPE_LABEL: Record<string, string> = {
  article: "Article", book: "Book", inproceedings: "Conference paper", conference: "Conference paper", incollection: "Book chapter", inbook: "Book part",
  phdthesis: "PhD thesis", mastersthesis: "Master’s thesis", thesis: "Thesis", techreport: "Report", report: "Report", online: "Web page", www: "Web page",
  misc: "Misc", unpublished: "Unpublished", manual: "Manual", proceedings: "Proceedings", booklet: "Booklet", software: "Software", dataset: "Dataset",
  web: "Web page", periodical: "Periodical", repository: "Repository", chapter: "Chapter", anthology: "Anthology",
};
export const typeLabel = (t: string) => TYPE_LABEL[t.toLowerCase()] ?? (t ? t[0]!.toUpperCase() + t.slice(1) : "Entry");

/** Fields offered in the editor per entry type; `*` marks the ones BibTeX/BibLaTeX require. */
export const TYPE_FIELDS: Record<string, string[]> = {
  article: ["author*", "title*", "journal*", "year*", "volume", "number", "pages", "doi", "url"],
  book: ["author*", "title*", "publisher*", "year*", "edition", "address", "isbn", "doi", "url"],
  inproceedings: ["author*", "title*", "booktitle*", "year*", "pages", "publisher", "address", "doi", "url"],
  incollection: ["author*", "title*", "booktitle*", "publisher*", "year*", "editor", "pages", "doi"],
  inbook: ["author*", "title*", "booktitle", "chapter", "publisher*", "year*", "pages"],
  phdthesis: ["author*", "title*", "school*", "year*", "address", "url"],
  mastersthesis: ["author*", "title*", "school*", "year*", "address", "url"],
  thesis: ["author*", "title*", "type*", "institution*", "year*", "url"],
  techreport: ["author*", "title*", "institution*", "year*", "number", "url"],
  report: ["author*", "title*", "type*", "institution*", "year*", "number", "url"],
  online: ["author", "title*", "url*", "year", "urldate", "organization"],
  misc: ["author", "title", "howpublished", "year", "note", "url", "doi"],
  unpublished: ["author*", "title*", "note*", "year"],
  manual: ["title*", "author", "organization", "year", "url"],
  proceedings: ["title*", "year*", "editor", "publisher", "address"],
  booklet: ["title*", "author", "howpublished", "year"],
  software: ["author", "title*", "url*", "version", "year"],
  dataset: ["author", "title*", "url", "doi", "year"],
};
export const ENTRY_TYPES = Object.keys(TYPE_FIELDS);
export const LONG_FIELDS = new Set(["title", "abstract", "note", "annote", "author", "editor", "booktitle", "keywords"]);
