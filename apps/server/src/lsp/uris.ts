import { fileURLToPath, pathToFileURL } from "node:url";

/** Virtual root the browser client uses. */
export const CLIENT_ROOT = "file:///project";

/**
 * Replace occurrences of the path/URI prefix `from` by `to`, but only where `from` is a whole prefix: not in the
 * middle of a longer path (`/var` + `from`) and not followed by more name characters (`file:///projects`).
 */
function replacePrefix(text: string, from: string, to: string): string {
  if (!text.includes(from)) return text;
  let out = "";
  let i = 0;
  for (;;) {
    const at = text.indexOf(from, i);
    if (at === -1) return out + text.slice(i);
    const before = text[at - 1];
    const after = text[at + from.length];
    out += text.slice(i, at);
    const whole = (before === undefined || !/[\w.~%/-]/.test(before)) && (after === undefined || !/[\w.~%-]/.test(after));
    out += whole ? to : from;
    i = at + from.length;
  }
}

/**
 * Translates between the client's virtual workspace (`file:///project/...`) and the real directory the language
 * server runs in (`file://<dir>/...`), including raw filesystem paths that appear in messages.
 */
export class UriMapper {
  /** `file:///abs/dir` (no trailing slash, percent-encoded as Node does) */
  readonly serverRoot: string;
  private readonly rawDirs: string[];
  private readonly serverRoots: string[];

  /** @param dir the real workspace directory; `aliases` are other spellings of it (e.g. before realpath). */
  constructor(readonly dir: string, aliases: string[] = []) {
    this.serverRoot = pathToFileURL(dir).href.replace(/\/$/, "");
    const dirs = [dir, ...aliases].map((d) => d.replace(/\/$/, ""));
    this.rawDirs = [...new Set(dirs)].sort((a, b) => b.length - a.length);
    this.serverRoots = [...new Set(dirs.map((d) => pathToFileURL(d).href.replace(/\/$/, "")))];
  }

  /** Cheap pre-check on raw JSON text: does it contain anything `toClient` would rewrite? */
  mentionsServerPaths(text: string): boolean {
    return this.rawDirs.some((d) => text.includes(d)) || this.serverRoots.some((r) => text.includes(r));
  }

  toServerString(s: string): string {
    return replacePrefix(s, CLIENT_ROOT, this.serverRoot);
  }

  toClientString(s: string): string {
    let out = s;
    for (const root of this.serverRoots) out = replacePrefix(out, root, CLIENT_ROOT);
    for (const raw of this.rawDirs) out = replacePrefix(out, raw, "/project");
    return out;
  }

  /** Deep-rewrite all strings (and object keys, used by `changes` maps in WorkspaceEdit) of a JSON value. */
  toServer<T>(value: T): T {
    return mapStrings(value, (s) => this.toServerString(s)) as T;
  }

  toClient<T>(value: T): T {
    return mapStrings(value, (s) => this.toClientString(s)) as T;
  }

  /** Project-relative path of a client URI (`file:///project/a%20b.typ` -> `a b.typ`), or null. */
  clientUriToPath(uri: string): string | null {
    if (!uri.startsWith(`${CLIENT_ROOT}/`)) return null;
    try {
      return decodeURIComponent(uri.slice(CLIENT_ROOT.length + 1));
    } catch {
      return null;
    }
  }

  /** Server-side URI for a project-relative path. */
  serverUri(path: string): string {
    return pathToFileURL(`${this.dir}/${path}`).href;
  }

  /** Absolute file system path of a project-relative path. */
  absolute(path: string): string {
    return `${this.dir}/${path}`;
  }

  /** Project-relative path for a server URI inside the workspace, or null. */
  serverUriToPath(uri: string): string | null {
    try {
      const p = fileURLToPath(uri);
      return p.startsWith(`${this.dir}/`) ? p.slice(this.dir.length + 1) : null;
    } catch {
      return null;
    }
  }
}

function mapStrings(value: unknown, fn: (s: string) => string): unknown {
  if (typeof value === "string") return fn(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[fn(k)] = mapStrings(v, fn);
    return out;
  }
  return value;
}
