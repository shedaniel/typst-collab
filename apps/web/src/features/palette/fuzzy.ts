/** Subsequence fuzzy match with a preference for word starts and contiguous runs. Returns null on no match. */
export function fuzzyScore(query: string, text: string): { score: number; positions: number[] } | null {
  if (!query) return { score: 0, positions: [] };
  const q = query.toLowerCase(), t = text.toLowerCase();
  const positions: number[] = [];
  let score = 0, ti = 0, prev = -2;
  for (let qi = 0; qi < q.length; qi++) {
    const found = t.indexOf(q[qi]!, ti);
    if (found < 0) return null;
    positions.push(found);
    score += 1;
    if (found === prev + 1) score += 3;
    const before = found === 0 ? "/" : t[found - 1]!;
    if ("/ -_.".includes(before)) score += 4;
    score -= Math.min(found - ti, 6) * 0.1;
    prev = found;
    ti = found + 1;
  }
  const base = t.lastIndexOf("/") + 1;
  if (positions[0]! >= base) score += 3; // matches in the file name beat matches in directories
  return { score: score - text.length * 0.01, positions };
}

export function highlight(text: string, positions: number[]): (string | { m: string })[] {
  const out: (string | { m: string })[] = [];
  const set = new Set(positions);
  let buf = "", mbuf = "";
  for (let i = 0; i < text.length; i++) {
    if (set.has(i)) { if (buf) { out.push(buf); buf = ""; } mbuf += text[i]; }
    else { if (mbuf) { out.push({ m: mbuf }); mbuf = ""; } buf += text[i]; }
  }
  if (buf) out.push(buf);
  if (mbuf) out.push({ m: mbuf });
  return out;
}
