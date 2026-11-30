import { CLIENT_ROOT } from "./uris";

/**
 * Confinement of everything a browser client sends to its language server (accounts mode: viewers and guests get a tinymist process too).
 * The old check only looked at fields NAMED `*uri` and compared strings by prefix, so `file:///project/../<other project>/main.typ` passed
 * and became a real path outside the caller's workspace. Now EVERY string of a message (any field, any depth, object keys included) is
 * examined, except fields that carry document text or free text:
 *  - a `file:` URI must be exactly `file:///project` or `file:///project/<segments>`: no host, no `.` / `..` segment, no backslash, no
 *    encoded slash / backslash / NUL (`%2f` `%5c` `%00`: they would decode to something the check cannot see), no query or fragment;
 *  - an absolute file system path (`/etc/x`, `\\server\x`, `C:\x`, `~/x`) is refused outright (the editor only speaks URIs);
 *  - every other URI scheme is left alone (tinymist's `untitled:` documents, ...), they do not name files.
 * After a message passes, `UriMapper.toServer` rewrites the virtual root into the leased workspace directory, so a path built from checked
 * segments cannot leave it. Whatever tinymist itself reads from inside a document is handled by the workspace layout (opaque directory
 * names, 0700, no symlinks), see `core/workspace.ts`.
 */

/** Keys whose values are document text / free text (never paths): not inspected. */
const FREE_TEXT_KEYS = new Set(["text", "newText", "insertText", "query", "label", "message", "value", "newName", "detail", "documentation", "filterText", "sortText", "title", "name", "languageId"]);

const FILE_URI = /^file:\/\/\/project(?:\/|$)/i;

/** Why `uri` (a string starting with `file:`) is not a plain URI inside the virtual project root, or null. */
export function fileUriProblem(uri: string): string | null {
  if (!FILE_URI.test(uri)) return "file URI outside the project";
  if (/[\\?#]/.test(uri) || /%(?:2f|5c|00)/i.test(uri)) return "file URI with an ambiguous path";
  let rest = uri.slice("file:///project".length);
  if (rest === "") return null;
  try { rest = decodeURIComponent(rest); } catch { return "malformed file URI"; }
  if (/[\\\u0000]/.test(rest)) return "file URI with an ambiguous path";
  for (const seg of rest.split("/").slice(1)) if (seg === "." || seg === "..") return "file URI that leaves the project";
  return null;
}

const ABSOLUTE_PATH = /^(?:\/(?=.)|\\|~[\\/]|[A-Za-z]:[\\/])/;

/** First problem found in a client message, or null. `key` is the field name of `value` (free-text fields are skipped). */
export function messageProblem(value: unknown, key = ""): string | null {
  if (typeof value === "string") {
    if (FREE_TEXT_KEYS.has(key)) return null;
    if (/^file:/i.test(value)) return fileUriProblem(value);
    if (value.length > 1 && ABSOLUTE_PATH.test(value)) {
      // "/" alone is a completion trigger character; a longer absolute path is only fine as the virtual root itself
      if (value === "/project" || value.startsWith("/project/")) return value.split("/").some((s) => s === ".." || s === ".") ? "path that leaves the project" : null;
      return "file system path outside the project";
    }
    return null;
  }
  if (Array.isArray(value)) { for (const v of value) { const p = messageProblem(v, key); if (p) return p; } return null; }
  if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (/^file:/i.test(k)) { const p = fileUriProblem(k); if (p) return p; } // WorkspaceEdit.changes is keyed by URI
      else if (k.length > 1 && ABSOLUTE_PATH.test(k)) return "file system path outside the project";
      const p = messageProblem(v, k);
      if (p) return p;
    }
  }
  return null;
}

export { CLIENT_ROOT };
