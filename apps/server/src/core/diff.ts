export interface TextOp { pos: number; del: number; ins: string }

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** Trim common prefix/suffix without splitting surrogate pairs. Returns [prefix, suffix] lengths. */
function trim(a: string, b: string): [number, number] {
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  if (p > 0 && isHigh(a.charCodeAt(p - 1))) p--;
  let s = 0;
  const maxS = max - p;
  while (s < maxS && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  if (s > 0 && isLow(a.charCodeAt(a.length - s))) s--;
  return [p, s];
}

const splitLines = (s: string): string[] => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** Myers diff over line ids. Returns matched [aIdx, bIdx] pairs, or null if the edit distance exceeds `maxD`. */
export function lcsPairs(a: number[], b: number[], maxD: number): [number, number][] | null {
  const n = a.length, m = b.length, max = Math.min(n + m, maxD), off = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
  }
  if (found < 0) return null;
  const pairs: [number, number][] = [];
  let x = n, y = m;
  for (let d = found; d > 0; d--) {
    const pv = trace[d]!; // v as it was before round d
    const k = x - y;
    const down = k === -d || (k !== d && pv[off + k - 1]! < pv[off + k + 1]!);
    const prevK = down ? k + 1 : k - 1;
    const px = pv[off + prevK]!, py = px - prevK;
    const mx = down ? px : px + 1, my = down ? py + 1 : py;
    while (x > mx && y > my) { x--; y--; pairs.push([x, y]); }
    x = px; y = py;
  }
  while (x > 0 && y > 0) { x--; y--; pairs.push([x, y]); }
  return pairs.reverse();
}

/**
 * Minimal edit script turning `a` into `b`: common prefix/suffix trimmed, then a line-level Myers diff of the middle
 * (so collaborators' cursors in untouched regions survive), each hunk re-trimmed at character level.
 * Ops are in coordinates of `a` and non-overlapping, ascending; apply them last-to-first.
 */
export function diffOps(a: string, b: string): TextOp[] {
  if (a === b) return [];
  const [p, s] = trim(a, b);
  const aEnd = a.length - s, bEnd = b.length - s;
  const midA = a.slice(p, aEnd), midB = b.slice(p, bEnd);
  const whole = (): TextOp[] => [{ pos: p, del: aEnd - p, ins: midB }];
  if (!midA.includes("\n") && !midB.includes("\n")) return whole();
  if (midA.length * midB.length > 4e10 || midA.length + midB.length > 4_000_000) return whole();

  const la = splitLines(midA), lb = splitLines(midB);
  const ids = new Map<string, number>();
  const id = (l: string) => ids.get(l) ?? (ids.set(l, ids.size), ids.size - 1);
  const pairs = lcsPairs(la.map(id), lb.map(id), 1500);
  if (!pairs) return whole();

  // offsets of each line start within the middle region
  const offA: number[] = [0], offB: number[] = [0];
  for (const l of la) offA.push(offA[offA.length - 1]! + l.length);
  for (const l of lb) offB.push(offB[offB.length - 1]! + l.length);

  const ops: TextOp[] = [];
  const hunk = (ai: number, aj: number, bi: number, bj: number) => {
    const sa = offA[ai]!, ea = offA[aj]!, sb = offB[bi]!, eb = offB[bj]!;
    if (sa === ea && sb === eb) return;
    const x = midA.slice(sa, ea), y = midB.slice(sb, eb);
    const [cp, cs] = trim(x, y);
    ops.push({ pos: p + sa + cp, del: x.length - cp - cs, ins: y.slice(cp, y.length - cs) });
  };
  let ai = 0, bi = 0;
  for (const [ma, mb] of pairs) {
    hunk(ai, ma, bi, mb);
    ai = ma + 1; bi = mb + 1;
  }
  hunk(ai, la.length, bi, lb.length);
  return ops;
}

export function applyOps(s: string, ops: TextOp[]): string {
  let out = s;
  for (let i = ops.length - 1; i >= 0; i--) {
    const o = ops[i]!;
    out = out.slice(0, o.pos) + o.ins + out.slice(o.pos + o.del);
  }
  return out;
}

/** Minimal-diff update of a Y.Text-like target. */
export function applyDiff(target: { insert(i: number, s: string): void; delete(i: number, n: number): void; toString(): string }, next: string): boolean {
  const ops = diffOps(target.toString(), next);
  for (let i = ops.length - 1; i >= 0; i--) {
    const o = ops[i]!;
    if (o.del) target.delete(o.pos, o.del);
    if (o.ins) target.insert(o.pos, o.ins);
  }
  return ops.length > 0;
}
