/**
 * LaTeX → Typst, the one converter used everywhere (paste chip, "Convert selection from LaTeX", the equation dialog).
 * Detection is synchronous and cheap; conversion lazy-loads `tex2typst` (its own chunk) on first use.
 *
 * Handles inline (`$…$`, `\(…\)`) and display math (`$$…$$`, `\[…\]`, equation/align/gather/multline/… environments),
 * keeps `&` alignment and `\\` line breaks, maps `\label{x}` to a Typst label, drops `\tag`/`\nonumber`, and converts the
 * math segments inside prose ("Let $\alpha$ be …") while leaving the prose alone (plus a few text macros).
 */

type Tex2Typst = (tex: string, options?: Record<string, unknown>) => string;
let lib: Promise<Tex2Typst> | null = null;
/** Starts loading the converter (call on hover/focus to hide the latency). */
export const preloadLatex = () => (lib ??= import("tex2typst").then((m) => m.tex2typst as Tex2Typst));

/** Display-math environments whose body is converted as one aligned block. */
const DISPLAY_ENVS = ["equation", "equation*", "align", "align*", "aligned", "alignat", "alignat*", "gather", "gather*", "gathered", "multline", "multline*", "flalign", "flalign*", "eqnarray", "eqnarray*", "split", "displaymath", "math"];
/** Environments tex2typst converts itself (matrices, cases, arrays). */
const INNER_ENVS = ["matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix", "smallmatrix", "cases", "dcases", "rcases", "array", "subarray"];

const ENV_RE = /\\begin\{([a-zA-Z]+\*?)\}([\s\S]*?)\\end\{\1\}/g;
const MATH_CMD = /\\(?:frac|dfrac|tfrac|sqrt|sum|prod|int|iint|oint|lim|infty|partial|nabla|alpha|beta|gamma|delta|epsilon|varepsilon|theta|vartheta|lambda|mu|pi|sigma|tau|phi|varphi|omega|Gamma|Delta|Theta|Lambda|Sigma|Phi|Psi|Omega|mathbb|mathcal|mathbf|mathrm|mathit|mathfrak|mathsf|boldsymbol|operatorname|left|right|cdot|cdots|ldots|times|leq|geq|neq|approx|equiv|sim|to|mapsto|rightarrow|Rightarrow|leftrightarrow|Leftrightarrow|in|notin|subset|subseteq|cup|cap|forall|exists|pm|mp|hat|bar|vec|tilde|dot|ddot|overline|underline|overbrace|underbrace|binom|text|quad|qquad|log|ln|exp|sin|cos|tan|max|min|det)(?![a-zA-Z])/;

export interface LatexDetection {
  /** "math": the whole text is one formula; "prose": text with embedded math segments. */
  kind: "math" | "prose";
  display: boolean;
  /** number of math segments found (prose) or 1 */
  segments: number;
}

/** Very strong hints that a text is (or contains) LaTeX math. Cheap; runs on every paste. */
export function detectLatex(text: string): LatexDetection | null {
  const t = text.trim();
  if (!t || t.length > 20_000) return null;
  // Typst sources are never touched: `#set`, `#let`, function calls with `#`, Typst math with `frac(`…
  if (/(^|\n)\s*#(set|let|show|import|include)\b/.test(t)) return null;
  const whole = unwrapMath(t);
  if (whole) {
    if (!whole.env && !MATH_CMD.test(whole.body) && !/[\\^_{}]/.test(whole.body)) return null;
    return { kind: "math", display: whole.display, segments: 1 };
  }
  const segs = mathSegments(t);
  if (segs.length && segs.some((s) => MATH_CMD.test(s.body) || /\\[a-zA-Z]+|[\^_]\{/.test(s.body))) return { kind: "prose", display: false, segments: segs.length };
  // bare formula without delimiters: needs at least one real command and almost no prose words
  if (MATH_CMD.test(t) && !/\n\s*\n/.test(t)) {
    const words = t.replace(/\\[a-zA-Z]+(\{[^}]*\})?/g, " ").match(/[A-Za-z]{4,}/g) ?? [];
    if (words.length <= 2) return { kind: "math", display: /\\\\|&|\n/.test(t), segments: 1 };
  }
  return null;
}

interface Unwrapped { body: string; display: boolean; env?: string }

/** If the whole text is one delimited formula, its body. */
export function unwrapMath(t: string): Unwrapped | null {
  let m: RegExpExecArray | null;
  if ((m = /^\$\$([\s\S]+)\$\$$/.exec(t))) return { body: m[1]!, display: true };
  if ((m = /^\\\[([\s\S]+)\\\]$/.exec(t))) return { body: m[1]!, display: true };
  if ((m = /^\\\(([\s\S]+)\\\)$/.exec(t))) return { body: m[1]!, display: false };
  if ((m = /^\$([^$]+)\$$/.exec(t))) return { body: m[1]!, display: false };
  if ((m = /^\\begin\{([a-zA-Z]+\*?)\}([\s\S]*)\\end\{\1\}$/.exec(t)) && DISPLAY_ENVS.includes(m[1]!)) return { body: m[2]!, display: true, env: m[1] };
  if (m && INNER_ENVS.includes(m[1]!)) return { body: t, display: true };
  return null;
}

interface Segment { from: number; to: number; body: string; display: boolean; env?: string }

/** Math segments embedded in prose, in order, non-overlapping. Escaped `\$` is not a delimiter. */
export function mathSegments(t: string): Segment[] {
  const out: Segment[] = [];
  const re = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<!\\)\$((?:[^$\\\n]|\\[\s\S])+?)\$|\\begin\{([a-zA-Z]+\*?)\}([\s\S]*?)\\end\{\5\}/g;
  for (const m of t.matchAll(re)) {
    const from = m.index!, to = from + m[0].length;
    if (m[5] && !DISPLAY_ENVS.includes(m[5]) && !INNER_ENVS.includes(m[5])) continue;
    if (m[1] != null) out.push({ from, to, body: m[1], display: true });
    else if (m[2] != null) out.push({ from, to, body: m[2], display: true });
    else if (m[3] != null) out.push({ from, to, body: m[3], display: false });
    else if (m[4] != null) out.push({ from, to, body: m[4], display: false });
    else if (m[5]) out.push(INNER_ENVS.includes(m[5]) ? { from, to, body: m[0], display: true } : { from, to, body: m[6]!, display: true, env: m[5] });
  }
  return out;
}

export interface ConvertedMath { typst: string; label: string | null; error: string | null }

/** Body of one formula (no delimiters) → Typst math (no `$`). Never throws. */
export async function latexMathToTypst(body: string): Promise<ConvertedMath> {
  const conv = await preloadLatex();
  return convertBody(conv, body);
}

function convertBody(conv: Tex2Typst, raw: string): ConvertedMath {
  let body = raw;
  let label: string | null = null;
  body = body.replace(/\\label\{([^}]*)\}/g, (_, l: string) => { label ??= l.trim().replace(/\s+/g, "-"); return ""; });
  body = body.replace(/\\(nonumber|notag)\b/g, "").replace(/\\tag\*?\{[^}]*\}/g, "");
  // an aligned-but-not-wrapped multi-line body (align contents) converts line by line so `&` and `\\` survive
  const envs = DISPLAY_ENVS.filter((e) => e !== "math");
  body = body.replace(ENV_RE, (all, env: string, inner: string) => (envs.includes(env) ? inner : all));
  body = body.trim();
  try {
    const rows = splitRows(body);
    const aligned = rows.length > 1 || topLevelAmpersand(body);
    const res = conv(aligned ? `\\begin{aligned}${body}\\end{aligned}` : body, { nonStrict: true }).trim();
    return { typst: aligned ? breakRows(res) : res, label, error: null };
  } catch (e) {
    return { typst: "", label, error: e instanceof Error ? e.message : String(e) };
  }
}

const topLevelAmpersand = (s: string) => splitRows(s.replace(/\\begin\{([a-zA-Z]+\*?)\}[\s\S]*?\\end\{\1\}/g, "")).some((r) => /(?<!\\)&/.test(r.replace(/\{[^{}]*\}/g, "")));

/** Typst output of an aligned block: put each top-level `\` row break on its own line. */
function breakRows(s: string): string {
  let out = "", depth = 0, str = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (str) { out += c; if (c === "\\") { out += s[i + 1] ?? ""; i++; } else if (c === '"') str = false; continue; }
    if (c === '"') str = true;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    if (c === "\\" && depth === 0 && (s[i + 1] === " " || i === s.length - 1) && (i === 0 || s[i - 1] === " ")) {
      out = out.replace(/\s+$/, "") + " \\\n";
      while (s[i + 1] === " ") i++;
      continue;
    }
    if (c === "\\") { out += c + (s[i + 1] ?? ""); i++; continue; }
    out += c;
  }
  return out.replace(/ \\\n$/, "").trim();
}

/** Split at top-level `\\` (not inside braces or nested environments such as cases/matrix). */
function splitRows(s: string): string[] {
  const rows: string[] = [];
  let depth = 0, env = 0, cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s.startsWith("\\begin{", i)) env++;
    else if (s.startsWith("\\end{", i)) env--;
    const c = s[i]!;
    if (c === "\\" && s[i + 1] === "\\" && depth === 0 && env === 0) { rows.push(cur); cur = ""; i++; continue; }
    if (c === "\\") { cur += c + (s[i + 1] ?? ""); i++; continue; }
    if (c === "{") depth++; else if (c === "}") depth--;
    cur += c;
  }
  rows.push(cur);
  return rows.filter((r, i) => r.trim() || i === 0);
}

const wrap = (m: string, display: boolean) => (display ? (m.includes("\n") ? `$\n  ${m.replace(/\n/g, "\n  ")}\n$` : `$ ${m} $`) : `$${m}$`);

export interface ConvertedText { typst: string; converted: number; failed: number }

/**
 * Text that is, or contains, LaTeX math → Typst source with `$…$`. Prose around the formulas is kept, with a few
 * common text macros mapped (`\textbf`, `\emph`, `\cite`, `\ref`, sections). Formulas tex2typst cannot read stay raw.
 */
export async function convertLatexText(text: string): Promise<ConvertedText> {
  const conv = await preloadLatex();
  const t = text.trim();
  const whole = unwrapMath(t) ?? (detectLatex(t)?.kind === "math" && !mathSegments(t).length ? { body: t, display: /\\\\|&|\n/.test(t) } : null);
  if (whole) {
    const r = convertBody(conv, whole.body);
    if (r.error) return { typst: text, converted: 0, failed: 1 };
    return { typst: wrap(r.typst, whole.display) + (r.label ? ` <${r.label}>` : ""), converted: 1, failed: 0 };
  }
  let out = "", last = 0, converted = 0, failed = 0;
  for (const seg of mathSegments(text)) {
    out += proseMacros(text.slice(last, seg.from));
    const r = convertBody(conv, seg.body);
    if (r.error) { failed++; out += text.slice(seg.from, seg.to); }
    else { converted++; out += wrap(r.typst, seg.display) + (r.label ? ` <${r.label}>` : ""); }
    last = seg.to;
  }
  out += proseMacros(text.slice(last));
  return { typst: out, converted, failed };
}

/** The handful of LaTeX text macros that commonly travel with pasted formulas. */
export function proseMacros(s: string): string {
  return s
    .replace(/(?<!\\)%[^\n]*/g, "")
    .replace(/\\([%&])/g, "$1")
    .replace(/\\(?:textbf|bf)\{([^{}]*)\}/g, "*$1*")
    .replace(/\\(?:emph|textit|it)\{([^{}]*)\}/g, "_$1_")
    .replace(/\\texttt\{([^{}]*)\}/g, "`$1`")
    .replace(/\\(?:cite|citep|citet|parencite|textcite)\{([^{}]*)\}/g, (_, keys: string) => keys.split(",").map((k) => `@${k.trim()}`).join(" "))
    .replace(/\\(?:eqref|ref|autoref|cref|Cref)\{([^{}]*)\}/g, (_, k: string) => `@${k.trim()}`)
    .replace(/^\\section\*?\{([^{}]*)\}/gm, "= $1")
    .replace(/^\\subsection\*?\{([^{}]*)\}/gm, "== $1")
    .replace(/^\\subsubsection\*?\{([^{}]*)\}/gm, "=== $1")
    .replace(/\\label\{([^{}]*)\}/g, "<$1>")
    .replace(/(?<!\\)~/g, " ")
    .replace(/``([^']*)''/g, "\"$1\"");
}
