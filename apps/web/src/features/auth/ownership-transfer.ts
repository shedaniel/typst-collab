/** What the previous owner stays as after a transfer: nothing, an editor, or a project admin (role `manager`). */
export type KeepAccess = false | "editor" | "manager";

/** The `POST /api/projects/:id/transfer` body: the new owner by id, and what the previous owner keeps (`keepAccess` on/off, `keepAccessRole` which role). */
export type TransferBody = { userId: string; keepAccess: false } | { userId: string; keepAccess: true; keepAccessRole: "editor" | "manager" };
export function transferBody(toUserId: string, keep: KeepAccess): TransferBody {
  return keep ? { userId: toUserId, keepAccess: true, keepAccessRole: keep } : { userId: toUserId, keepAccess: false };
}

export interface TransferTarget { id: string; name: string; ownerName?: string | null; ownerId?: string | null }
export interface TransferOutcome { id: string; name: string; ok: boolean; error?: string }

/**
 * Transfer several projects one after the other (there is no bulk endpoint): one failure never stops the rest, and the outcome of every
 * project is kept so the person is told exactly what moved. Sequential on purpose: each transfer audits and recomputes usage.
 */
export async function transferMany(
  projects: TransferTarget[], toUserId: string, keep: KeepAccess,
  send: (projectId: string, body: TransferBody) => Promise<unknown>,
  onProgress?: (done: number, total: number) => void,
): Promise<TransferOutcome[]> {
  const out: TransferOutcome[] = [];
  for (const p of projects) {
    try { await send(p.id, transferBody(toUserId, keep)); out.push({ id: p.id, name: p.name, ok: true }); }
    catch (e) { out.push({ id: p.id, name: p.name, ok: false, error: e instanceof Error ? e.message : String(e) }); }
    onProgress?.(out.length, projects.length);
  }
  return out;
}

/** "Moved 3 projects to you" / "Moved 2 of 3 projects; 1 failed". */
export function transferSummary(out: TransferOutcome[], toName: string, toMe: boolean): { title: string; detail?: string; failed: boolean } {
  const ok = out.filter((o) => o.ok), bad = out.filter((o) => !o.ok);
  const n = (x: number) => `${x} ${x === 1 ? "project" : "projects"}`;
  const who = toMe ? "you" : toName;
  if (!bad.length) return { title: ok.length === 1 ? `“${ok[0]!.name}” is now owned by ${who}` : `${n(ok.length)} are now owned by ${who}`, failed: false };
  return { title: `Moved ${ok.length} of ${n(out.length)} to ${who}`, detail: bad.slice(0, 3).map((b) => `“${b.name}”: ${b.error}`).join("\n"), failed: true };
}

/** Who a set of projects currently belongs to, for the confirmation text ("admin", "admin and Ada", "3 different owners"). */
export function ownersLabel(projects: Pick<TransferTarget, "ownerName">[]): string {
  const names = [...new Set(projects.map((p) => p.ownerName || "nobody"))];
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.length} different owners`;
}

/** Click selection in a list: a plain click toggles one, Shift extends from the last clicked row to this one. */
export function nextSelection(selected: ReadonlySet<string>, ids: readonly string[], clicked: string, last: string | null, shift: boolean): Set<string> {
  const out = new Set(selected);
  if (shift && last && last !== clicked) {
    const a = ids.indexOf(last), b = ids.indexOf(clicked);
    if (a >= 0 && b >= 0) {
      const [from, to] = a < b ? [a, b] : [b, a];
      const turnOn = !selected.has(clicked);
      for (let i = from; i <= to; i++) { if (turnOn) out.add(ids[i]!); else out.delete(ids[i]!); }
      return out;
    }
  }
  if (out.has(clicked)) out.delete(clicked); else out.add(clicked);
  return out;
}

/** The "Owned by" filter of a project list. */
export type OwnerFilter = "any" | "not-me" | `user:${string}`;
export function matchesOwner(f: OwnerFilter, ownerId: string | null | undefined, meId: string): boolean {
  if (f === "any") return true;
  if (f === "not-me") return ownerId !== meId;
  return ownerId === f.slice(5);
}
