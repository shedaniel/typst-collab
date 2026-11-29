/**
 * Read-only reader for Hayagriva YAML bibliographies (Typst's native format). Only what the panel shows is extracted:
 * top-level keys with type, title, author(s), date, and a few venue fields. Not a general YAML parser.
 */
export interface HayagrivaEntry {
  key: string;
  type: string;
  title: string;
  authors: string[];
  date: string;
  venue: string;
  doi: string;
  url: string;
  /** 1-based line of the key. */
  line: number;
  from: number;
}

const unquote = (s: string) => {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1).replace(/\\"/g, '"').replace(/''/g, "'");
  return t.replace(/\s+#.*$/, "");
};

const inlineList = (s: string) => {
  const t = s.trim();
  if (!t.startsWith("[") || !t.endsWith("]")) return null;
  return t.slice(1, -1).split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(unquote).filter(Boolean);
};

/** Names in Hayagriva are "Family, Given"; show family names. */
const family = (n: string) => n.split(",")[0]!.trim();

export function parseHayagriva(src: string): HayagrivaEntry[] {
  const out: HayagrivaEntry[] = [];
  const lines = src.split(/\r?\n/);
  let offset = 0;
  let cur: HayagrivaEntry | null = null;
  let entryIndent = -1;
  // field being read as a nested block (e.g. `title:\n  value: …` or `author:\n  - …`)
  let block: { name: string; indent: number; parent: string } | null = null;
  const offsets: number[] = [];
  for (const l of lines) { offsets.push(offset); offset += l.length + 1; }

  const set = (e: HayagrivaEntry, name: string, value: string, parent = "") => {
    const v = unquote(value);
    const n = name.toLowerCase();
    if (parent === "parent") {
      if (n === "title" && !e.venue) e.venue = v;
      return;
    }
    if (n === "type") e.type = v;
    else if (n === "title" || (n === "value" && parent === "title")) e.title = v;
    else if (n === "author" || n === "editor") { const list = inlineList(value); if (list) e.authors.push(...list.map(family)); else if (v) e.authors.push(family(v)); }
    else if (n === "date") e.date = v;
    else if (n === "doi") e.doi = v;
    else if (n === "url" || (n === "value" && parent === "url")) e.url = v;
    else if (n === "publisher" && !e.venue) e.venue = v;
  };

  lines.forEach((raw, i) => {
    if (/^\s*(#.*)?$/.test(raw)) return;
    const indent = /^\s*/.exec(raw)![0].length;
    const text = raw.trim();
    if (indent === 0) {
      const m = /^("[^"]+"|'[^']+'|[^\s:#][^:]*?)\s*:\s*(.*)$/.exec(text);
      if (!m) { cur = null; return; }
      cur = { key: unquote(m[1]!), type: "", title: "", authors: [], date: "", venue: "", doi: "", url: "", line: i + 1, from: offsets[i]! };
      out.push(cur);
      entryIndent = -1;
      block = null;
      return;
    }
    if (!cur) return;
    const e: HayagrivaEntry = cur;
    if (entryIndent < 0) entryIndent = indent;
    if (block && indent > block.indent) {
      const item = /^-\s*(.*)$/.exec(text);
      if (item) { if (block.name === "author" || block.name === "editor") { const kv = /^name\s*:\s*(.*)$/.exec(item[1]!); e.authors.push(family(unquote(kv ? kv[1]! : item[1]!))); } return; }
      const kv = /^([\w-]+)\s*:\s*(.*)$/.exec(text);
      if (kv && kv[2]) {
        if (block.name === "parent") set(e, kv[1]!, kv[2], "parent");
        else if ((block.name === "author" || block.name === "editor") && kv[1] === "name") e.authors.push(family(unquote(kv[2])));
        else if (block.name === "serial-number" && kv[1] === "doi") e.doi = unquote(kv[2]);
        else set(e, kv[1]!, kv[2], block.name);
      }
      return;
    }
    if (indent !== entryIndent) return;
    block = null;
    const kv = /^([\w-]+)\s*:\s*(.*)$/.exec(text);
    if (!kv) return;
    if (!kv[2] || kv[2].trim() === "") { block = { name: kv[1]!.toLowerCase(), indent, parent: "" }; return; }
    set(e, kv[1]!, kv[2]);
  });
  return out;
}
