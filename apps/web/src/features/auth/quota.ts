/** A per-user override: `null` = follow the instance default, `0` = unlimited, anything else a number (MiB or projects). */
export type QuotaMode = "default" | "unlimited" | "custom";

export const quotaModeOf = (v: number | null | undefined): QuotaMode => (v === null || v === undefined ? "default" : v === 0 ? "unlimited" : "custom");

/** The value to send, or an error in words. A custom value must be a whole number of at least 1. */
export function quotaValue(mode: QuotaMode, raw: string, what: string, max = 100_000_000): { ok: true; value: number | null } | { ok: false; error: string } {
  if (mode === "default") return { ok: true, value: null };
  if (mode === "unlimited") return { ok: true, value: 0 };
  const t = raw.trim();
  if (!/^\d+$/.test(t) || Number(t) < 1) return { ok: false, error: `${what}: enter a whole number of at least 1, or choose unlimited.` };
  if (Number(t) > max) return { ok: false, error: `${what}: that is more than the server accepts.` };
  return { ok: true, value: Number(t) };
}

/** What an override means for the person reading the table. */
export function quotaWords(v: number | null | undefined, unit: "MiB" | "projects", effective: number | null | undefined): string {
  if (v === null || v === undefined) return effective ? "Instance default" : "Instance default (no limit)";
  if (v === 0) return "Unlimited";
  return unit === "MiB" ? `${v.toLocaleString("en")} MB` : `${v.toLocaleString("en")} ${v === 1 ? "project" : "projects"}`;
}

/** The nine instance limits (docs/AUTH.md §10): label, unit, the documented default and a one-line explanation. `0` means unlimited for all of them. */
export interface LimitField { key: "defaultUserStorageMb" | "defaultUserMaxProjects" | "maxProjectMb" | "maxUploadMb" | "maxFilesPerProject" | "maxDocMb" | "maxCompilesPerUser" | "maxLspPerUser" | "maxWsPerIp"; label: string; unit: string; def: number; hint: string }
export const LIMIT_FIELDS: { group: string; fields: LimitField[] }[] = [
  { group: "Storage", fields: [
    { key: "defaultUserStorageMb", label: "Storage per user", unit: "MB", def: 1024, hint: "Everything a user owns: text, uploads and saved versions. Overrides per user are set on the Users page." },
    { key: "defaultUserMaxProjects", label: "Projects per user", unit: "projects", def: 0, hint: "How many projects one account may own." },
    { key: "maxProjectMb", label: "Size of one project", unit: "MB", def: 0, hint: "A cap per project, on top of the owner’s storage." },
    { key: "maxUploadMb", label: "One upload", unit: "MB", def: 100, hint: "The largest single file. The owner’s remaining space can make it smaller." },
    { key: "maxFilesPerProject", label: "Files per project", unit: "files", def: 500, hint: "Text files and uploads together (folders and packages don’t count). Larger projects keep working but can’t add files." },
    { key: "maxDocMb", label: "Text of one project", unit: "MB", def: 64, hint: "The size of the live document. When it is reached, text can only shrink." },
  ] },
  { group: "Capacity", fields: [
    { key: "maxCompilesPerUser", label: "Compiles at once, per user", unit: "compiles", def: 2, hint: "Exports, page renders and checks running together. Administrators are exempt." },
    { key: "maxLspPerUser", label: "Editor sessions, per user", unit: "sessions", def: 4, hint: "Language-server connections, roughly one per open project tab." },
    { key: "maxWsPerIp", label: "Connections, per address", unit: "connections", def: 40, hint: "Live-editing and language-server sockets from one network address." },
  ] },
];

/** Parse the limits form: every field is a whole number from 0 (unlimited) up. Returns the changed values or the first problem per field. */
export function parseLimits(form: Record<string, string>, current: Record<string, number>): { patch: Record<string, number>; errors: Record<string, string> } {
  const patch: Record<string, number> = {}; const errors: Record<string, string> = {};
  for (const g of LIMIT_FIELDS) for (const f of g.fields) {
    const raw = (form[f.key] ?? "").trim();
    if (!/^\d+$/.test(raw)) { errors[f.key] = "Enter a whole number. 0 means unlimited."; continue; }
    const n = Number(raw);
    if (n > 100_000_000) { errors[f.key] = "That is more than the server accepts."; continue; }
    if (n !== current[f.key]) patch[f.key] = n;
  }
  return { patch, errors };
}
