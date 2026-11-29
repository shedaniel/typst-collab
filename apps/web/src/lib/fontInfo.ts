export interface FontFace { family: string; style: string }

const cache = new Map<string, FontFace[]>();

function readNames(view: DataView, fontOffset: number): FontFace | null {
  const numTables = view.getUint16(fontOffset + 4);
  let nameOff = -1;
  for (let i = 0; i < numTables; i++) {
    const rec = fontOffset + 12 + i * 16;
    const tag = String.fromCharCode(view.getUint8(rec), view.getUint8(rec + 1), view.getUint8(rec + 2), view.getUint8(rec + 3));
    if (tag === "name") { nameOff = view.getUint32(rec + 8); break; }
  }
  if (nameOff < 0) return null;
  const count = view.getUint16(nameOff + 2);
  const strOff = nameOff + view.getUint16(nameOff + 4);
  const found = new Map<number, string>();
  for (let i = 0; i < count; i++) {
    const r = nameOff + 6 + i * 12;
    const platform = view.getUint16(r), id = view.getUint16(r + 6), len = view.getUint16(r + 8), off = view.getUint16(r + 10);
    if (![1, 2, 16, 17].includes(id)) continue;
    if (found.has(id) && platform !== 3) continue;
    let s = "";
    const start = strOff + off;
    if (platform === 3 || platform === 0) for (let j = 0; j < len; j += 2) s += String.fromCharCode(view.getUint16(start + j));
    else for (let j = 0; j < len; j++) s += String.fromCharCode(view.getUint8(start + j));
    found.set(id, s);
  }
  const family = found.get(16) ?? found.get(1);
  return family ? { family, style: found.get(17) ?? found.get(2) ?? "Regular" } : null;
}

/** Reads family + style names out of a TTF/OTF/TTC file (the OpenType `name` table). */
export function parseFontFaces(buffer: ArrayBuffer): FontFace[] {
  try {
    const view = new DataView(buffer);
    const tag = view.getUint32(0);
    const offsets: number[] = [];
    if (tag === 0x74746366) { // 'ttcf'
      const n = view.getUint32(8);
      for (let i = 0; i < n; i++) offsets.push(view.getUint32(12 + i * 4));
    } else offsets.push(0);
    return offsets.map((o) => readNames(view, o)).filter((f): f is FontFace => !!f);
  } catch {
    return [];
  }
}

export async function fontFacesForAsset(url: string, hash: string): Promise<FontFace[]> {
  const hit = cache.get(hash);
  if (hit) return hit;
  const res = await fetch(url);
  if (!res.ok) return [];
  const faces = parseFontFaces(await res.arrayBuffer());
  cache.set(hash, faces);
  return faces;
}
