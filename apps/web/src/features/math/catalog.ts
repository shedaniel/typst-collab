import { SYMBOL_ROWS } from "./data/symbols.gen";

/**
 * The math & symbol palette's catalog: every `sym.*` and `emoji.*` name of the pinned Typst version (generated from
 * typst/codex, see data/genSymbols.ts) plus hand-written structures, accents and font styles. Every entry is verified
 * to compile with `.tools/typst` by catalog.test.ts.
 *
 * Templates use CodeMirror snippet syntax: `${placeholder}` fields, Tab moves between them.
 */

export type CategoryId =
  | "structures" | "greek" | "operators" | "relations" | "arrows" | "sets" | "calculus" | "logic" | "accents"
  | "brackets" | "fonts" | "letters" | "geometry" | "general" | "emoji";

export const CATEGORIES: { id: CategoryId; label: string; glyph: string }[] = [
  { id: "structures", label: "Structures", glyph: "√" },
  { id: "greek", label: "Greek", glyph: "α" },
  { id: "operators", label: "Operators", glyph: "±" },
  { id: "relations", label: "Relations", glyph: "≤" },
  { id: "arrows", label: "Arrows", glyph: "→" },
  { id: "sets", label: "Sets", glyph: "∈" },
  { id: "calculus", label: "Calculus", glyph: "∂" },
  { id: "logic", label: "Logic", glyph: "∀" },
  { id: "accents", label: "Accents", glyph: "x̂" },
  { id: "brackets", label: "Brackets", glyph: "⟨⟩" },
  { id: "fonts", label: "Styles", glyph: "𝔉" },
  { id: "letters", label: "Letters", glyph: "ℝ" },
  { id: "geometry", label: "Shapes", glyph: "△" },
  { id: "general", label: "General", glyph: "§" },
  { id: "emoji", label: "Emoji", glyph: "🙂" },
];

export interface PaletteItem {
  id: string;
  /** Typst name (`arrow.r`, `emoji.face`) or template title */
  name: string;
  /** what the tile shows */
  glyph: string;
  category: CategoryId;
  kind: "sym" | "emoji" | "template";
  /** snippet template inserted inside math */
  math: string;
  /** snippet template inserted in markup */
  markup: string;
  /** source for the rendered preview (Typst math), when it differs from `math` */
  preview?: string;
  /** the code shown in the detail line */
  code: string;
  latex?: string;
  /** extra search words */
  keywords: string;
  /** Unicode text for Shift+Enter (symbols only) */
  char?: string;
}

/** Symbols that read better as `#sym.x` in markup than as an inline equation. */
const TEXT_CATEGORIES = new Set<CategoryId>(["general", "emoji"]);

const T = (name: string, category: CategoryId, glyph: string, math: string, keywords = "", latex?: string, preview?: string): PaletteItem => ({
  id: `t:${name}`, name, glyph, category, kind: "template", math, markup: `$${math}$`, code: math.replace(/\$\{([^}]*)\}/g, "$1"), keywords, latex,
  preview: preview ?? math.replace(/\$\{([^}]*)\}/g, (_, p: string) => p || "x"),
});

export const TEMPLATES: PaletteItem[] = [
  T("Fraction", "structures", "a⁄b", "frac(${a}, ${b})", "divide over", "\\frac"),
  T("Slash fraction", "structures", "a/b", "(${a})/(${b})", "divide"),
  T("Square root", "structures", "√x", "sqrt(${x})", "radical", "\\sqrt"),
  T("Root", "structures", "∛x", "root(${3}, ${x})", "nth radical cube", "\\sqrt[n]"),
  T("Binomial", "structures", "(ⁿₖ)", "binom(${n}, ${k})", "choose combination", "\\binom"),
  T("Power", "structures", "xⁿ", "${x}^(${n})", "superscript exponent"),
  T("Subscript", "structures", "xᵢ", "${x}_(${i})", "index"),
  T("Sub & superscript", "structures", "xᵢⁿ", "${x}_(${i})^(${n})", "attach"),
  T("Sum", "structures", "∑", "sum_(${i=1})^(${n}) ${a_i}", "sigma series", "\\sum"),
  T("Product", "structures", "∏", "product_(${i=1})^(${n}) ${a_i}", "pi", "\\prod"),
  T("Integral", "structures", "∫", "integral_(${a})^(${b}) ${f(x)} dif ${x}", "integrate", "\\int"),
  T("Double integral", "structures", "∬", "integral.double_(${D}) ${f} dif ${x} dif ${y}", "integrate area", "\\iint"),
  T("Contour integral", "structures", "∮", "integral.cont_(${C}) ${f} dif ${s}", "line closed", "\\oint"),
  T("Limit", "structures", "lim", "lim_(${x -> 0}) ${f(x)}", "approaches tends", "\\lim"),
  T("Derivative", "structures", "dy⁄dx", "(dif ${y})/(dif ${x})", "differential d"),
  T("Partial derivative", "structures", "∂f⁄∂x", "(partial ${f})/(partial ${x})", "differential", "\\partial"),
  T("Absolute value", "structures", "|x|", "abs(${x})", "modulus"),
  T("Norm", "structures", "‖x‖", "norm(${x})", "length magnitude"),
  T("Floor", "structures", "⌊x⌋", "floor(${x})", "round down", "\\lfloor"),
  T("Ceiling", "structures", "⌈x⌉", "ceil(${x})", "round up", "\\lceil"),
  T("Scaled brackets", "structures", "( )", "lr((${x}))", "left right auto size", "\\left"),
  T("Column vector", "structures", "(⋮)", "vec(${a}, ${b}, ${c})", "vector"),
  T("Matrix", "structures", "[⋱]", "mat(${a}, ${b}; ${c}, ${d})", "array grid", "\\begin{pmatrix}"),
  T("Cases", "structures", "{⋮", "cases(${x} &\"if\" ${x > 0}, ${0} &\"otherwise\")", "piecewise", "\\begin{cases}"),
  T("Overbrace", "structures", "⏞", "overbrace(${a + b}, ${n})", "annotation", "\\overbrace"),
  T("Underbrace", "structures", "⏟", "underbrace(${a + b}, ${n})", "annotation", "\\underbrace"),
  T("Cancel", "structures", "x̸", "cancel(${x})", "strike out"),
  T("Operator name", "structures", "op", "op(\"${argmax}\")_(${x})", "operatorname function", "\\operatorname"),
  T("Text in math", "structures", "\"t\"", "\"${text}\"", "words string", "\\text"),
  T("Aligned lines", "structures", "&=", "${a} &= ${b} \\\n  &= ${c}", "align multiline equations", "\\begin{align}", "a &= b \\ &= c"),
  T("Over / under limits", "structures", "lim", "limits(${A})_(${b})^(${t})", "attach above below"),

  T("Hat", "accents", "x̂", "hat(${x})", "circumflex", "\\hat"),
  T("Wide hat", "accents", "x̂", "hat(${x y})", "widehat", "\\widehat"),
  T("Tilde", "accents", "x̃", "tilde(${x})", "", "\\tilde"),
  T("Macron (bar)", "accents", "x̄", "macron(${x})", "bar overline mean", "\\bar"),
  T("Overline", "accents", "x̅", "overline(${x})", "conjugate", "\\overline"),
  T("Underline", "accents", "x̲", "underline(${x})", "", "\\underline"),
  T("Dot", "accents", "ẋ", "dot(${x})", "derivative", "\\dot"),
  T("Double dot", "accents", "ẍ", "dot.double(${x})", "second derivative", "\\ddot"),
  T("Triple dot", "accents", "x⃛", "dot.triple(${x})", "", "\\dddot"),
  T("Breve", "accents", "x̆", "breve(${x})", "", "\\breve"),
  T("Acute", "accents", "x́", "acute(${x})", "", "\\acute"),
  T("Grave", "accents", "x̀", "grave(${x})", "", "\\grave"),
  T("Caron", "accents", "x̌", "caron(${x})", "hacek check", "\\check"),
  T("Ring", "accents", "x̊", "circle(${x})", "circle", "\\mathring"),
  T("Vector arrow", "accents", "x⃗", "arrow(${x})", "vec", "\\vec"),
  T("Left arrow", "accents", "x⃖", "arrow.l(${x})", "", "\\overleftarrow"),
  T("Harpoon", "accents", "x⃑", "harpoon(${x})", ""),
  T("Prime", "accents", "x′", "${x}'", "derivative apostrophe", "'"),

  T("Bold", "fonts", "𝐱", "bold(${x})", "boldsymbol", "\\mathbf"),
  T("Italic", "fonts", "𝑥", "italic(${x})", "", "\\mathit"),
  T("Upright", "fonts", "x", "upright(${x})", "roman", "\\mathrm"),
  T("Sans-serif", "fonts", "𝗑", "sans(${x})", "", "\\mathsf"),
  T("Monospace", "fonts", "𝚡", "mono(${x})", "typewriter", "\\mathtt"),
  T("Blackboard bold", "fonts", "𝕏", "bb(${X})", "double struck", "\\mathbb"),
  T("Calligraphic", "fonts", "𝒳", "cal(${X})", "", "\\mathcal"),
  T("Script", "fonts", "𝒳", "scr(${X})", "roundhand", "\\mathscr"),
  T("Fraktur", "fonts", "𝔛", "frak(${X})", "gothic", "\\mathfrak"),
  T("Display size", "fonts", "D", "display(${x})", "displaystyle", "\\displaystyle"),
  T("Inline size", "fonts", "T", "inline(${x})", "textstyle", "\\textstyle"),
  T("Script size", "fonts", "S", "script(${x})", "scriptstyle", "\\scriptstyle"),
  T("Colour", "fonts", "◐", "#text(fill: ${red})[$${x}$]", "color", "\\color", "#text(fill: red)[$x$]"),
];
// the colour template switches to markup inside math, so it is its own markup form
TEMPLATES[TEMPLATES.length - 1]!.markup = "#text(fill: ${red})[$${x}$]";

const KEYWORDS: Record<string, string> = {
  infinity: "inf", "plus.minus": "pm", "eq.not": "ne neq", "lt.eq": "le leq", "gt.eq": "ge geq", "arrow.r": "to right", "dot.op": "cdot times",
  "dots.h": "ldots ellipsis", "dots.c": "cdots", nabla: "gradient del", partial: "derivative", emptyset: "empty null",
};

function symbolItems(): PaletteItem[] {
  return SYMBOL_ROWS.map(([name, char, cat, latex]) => {
    const category = cat as CategoryId;
    if (category === "emoji") {
      // math shapes one glyph per symbol; ZWJ sequences and flags need a text box there
      const multi = [...char.replace(/[︎️]/g, "")].length > 1;
      return { id: `e:${name}`, name, glyph: char, category, kind: "emoji", math: multi ? `#box[#emoji.${name}]` : `#emoji.${name}`, markup: `#emoji.${name}`, code: `emoji.${name}`, keywords: name.replace(/\./g, " "), char };
    }
    const markup = TEXT_CATEGORIES.has(category) ? `#sym.${name}` : `$${name}$`;
    return {
      id: `s:${name}`, name, glyph: char, category, kind: "sym", math: name, markup, code: `sym.${name}`, char,
      latex: latex ? latex.split(" ").map((l) => `\\${l}`).join(" ") : undefined,
      keywords: `${name.replace(/\./g, " ")} ${KEYWORDS[name] ?? ""}`,
    };
  });
}

let all: PaletteItem[] | null = null;
export function allItems(): PaletteItem[] {
  return (all ??= [...TEMPLATES, ...symbolItems()]);
}

let byId: Map<string, PaletteItem> | null = null;
export const itemById = (id: string) => (byId ??= new Map(allItems().map((i) => [i.id, i]))).get(id);

/** Ranked search over names, LaTeX aliases, keywords and the glyph itself. */
export function searchItems(query: string, limit = 240): PaletteItem[] {
  const q = query.trim().toLowerCase().replace(/^\\/, "");
  if (!q) return [];
  const scored: { item: PaletteItem; score: number }[] = [];
  for (const item of allItems()) {
    let score = 0;
    const name = item.name.toLowerCase();
    if (item.glyph === query.trim() || item.char === query.trim()) score = 100;
    else if (name === q) score = 90;
    else if (name.startsWith(q)) score = 70 - name.length * 0.1;
    else if (item.latex && item.latex.toLowerCase().split(" ").some((l) => l.slice(1) === q)) score = 85;
    else if (item.latex && item.latex.toLowerCase().includes(q)) score = 50;
    else if (new RegExp(`(^|[ .])${escapeRe(q)}`).test(name)) score = 55 - name.length * 0.1;
    else if (name.includes(q)) score = 35;
    else if (new RegExp(`(^| )${escapeRe(q)}`).test(item.keywords.toLowerCase())) score = 30;
    else continue;
    if (item.kind === "emoji") score -= 8; // math first
    scored.push({ item, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.item);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* ---------------------------------------------------------------- builders */

export type MatrixDelim = "(" | "[" | "{" | "|" | "||" | "none";

/** `mat(...)` with snippet fields; empty cells become fields named by position. */
export function buildMatrix(rows: number, cols: number, delim: MatrixDelim, cells?: string[][]): string {
  const d = delim === "(" ? "" : delim === "none" ? "delim: #none, " : delim === "||" ? 'delim: "‖", ' : `delim: "${delim}", `;
  const body = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => `\${${cells?.[r]?.[c] || `a_${r + 1}${c + 1}`}}`).join(", ")).join(";\n  ");
  return rows > 1 ? `mat(\n  ${d}${body},\n)` : `mat(${d}${body})`;
}

/** `cases(...)` with value/condition fields. */
export function buildCases(rows: number, reverse = false): string {
  const lines = Array.from({ length: rows }, (_, i) => `\${${i === rows - 1 ? "0" : `x_${i + 1}`}} &${i === rows - 1 ? '"otherwise"' : `"if" \${x ${i ? ">" : "<"} ${i}}`}`);
  return `cases(\n  ${reverse ? "reverse: #true,\n  " : ""}${lines.join(",\n  ")},\n)`;
}

/** Snippet template → plain source (fields filled with their placeholder text). */
export const templateToSource = (t: string) => t.replace(/\$\{([^}]*)\}/g, "$1");
