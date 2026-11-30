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

/** The nine instance limits (docs/AUTH.md §10): label, unit, the documented default and a one-line explanation. `0` means unlimited for all of them. */
export interface LimitField { why: string; key: "defaultUserStorageMb" | "defaultUserMaxProjects" | "maxProjectMb" | "maxUploadMb" | "maxFilesPerProject" | "maxDocMb" | "maxCompilesPerUser" | "maxLspPerUser" | "maxWsPerIp"; label: string; unit: string; def: number; hint: string }
export const LIMIT_FIELDS: { group: string; fields: LimitField[] }[] = [
  { group: "Storage", fields: [
    { key: "defaultUserStorageMb", why: "Charged to the owner of a project: their own edits, uploads and saved versions, and everything collaborators add to their projects. At 100 % uploads, imports, copies and new projects are refused; at 110 % edits that add text are refused as well. Administrators are never limited.", label: "Storage per user", unit: "MB", def: 1024, hint: "Everything a user owns: text, uploads and saved versions. Overrides per user are set on the Users page." },
    { key: "defaultUserMaxProjects", why: "Counts the projects an account owns, not the ones shared with it. Projects over the limit keep working; the owner just cannot create more.", label: "Projects per user", unit: "projects", def: 0, hint: "How many projects one account may own." },
    { key: "maxProjectMb", why: "A ceiling for one project (text, uploads and versions), independent of the owner's storage. Useful to stop a single project from eating a whole quota.", label: "Size of one project", unit: "MB", def: 0, hint: "A cap per project, on top of the owner’s storage." },
    { key: "maxUploadMb", why: "Checked against the size announced by the browser and again on the real bytes while they arrive. The owner's remaining space and the project's remaining size can lower it for one upload.", label: "One upload", unit: "MB", def: 100, hint: "The largest single file. The owner’s remaining space can make it smaller." },
    { key: "maxFilesPerProject", why: "Every file is copied to disk for the compiler and the language server and kept in the live document, so this protects the server more than storage. A project already above it keeps working but cannot add files.", label: "Files per project", unit: "files", def: 500, hint: "Text files and uploads together (folders and packages don’t count). Larger projects keep working but can’t add files." },
    { key: "maxDocMb", why: "Measured as the project's text bytes, a proxy for the size of the live Yjs document in every collaborator's browser. When it is reached text can only shrink.", label: "Text of one project", unit: "MB", def: 64, hint: "The size of the live document. When it is reached, text can only shrink." },
  ] },
  { group: "Capacity", fields: [
    { key: "maxCompilesPerUser", why: "PDF and image exports, page renders and checks that run at the same time for one account (also from MCP tools). The next one gets a 429 and is retried by the app. Administrators are exempt.", label: "Compiles at once, per user", unit: "compiles", def: 2, hint: "Exports, page renders and checks running together. Administrators are exempt." },
    { key: "maxLspPerUser", why: "A language server (tinymist) runs per open project tab. At the cap the next tab opens in basic mode and says so; close a tab to free a slot.", label: "Editor sessions, per user", unit: "sessions", def: 4, hint: "Language-server connections, roughly one per open project tab." },
    { key: "maxWsPerIp", why: "Live-editing and language-server sockets from one network address (a whole office can share one). Over it new connections are refused until some close.", label: "Connections, per address", unit: "connections", def: 40, hint: "Live-editing and language-server sockets from one network address." },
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
