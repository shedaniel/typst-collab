import { useLsp } from "~/features/editor/lsp/store";
import { pathToUri, uriToPath } from "~/features/editor/lsp/uri";

/** A point on a rendered page: 1-based page, pt from the page's top-left corner. */
export interface DocPoint { page: number; x: number; y: number }
/** 0-based line/character (UTF-16), as LSP counts. */
export interface SourcePoint { path: string; line: number; character: number }

/*
 * Exact source <-> document mapping: the server bridge answers these two requests with Typst's own
 * `jump_from_click` / `jump_from_cursor`, computed by tinymist from the same sources (see apps/server/src/lsp/jump.ts).
 * Both return null when the language server is not connected, so callers can fall back to text matching.
 */

function client() {
  const { client, status } = useLsp.getState();
  return status === "ready" ? client : null;
}

/**
 * At most one request per kind on the wire; a newer call replaces a queued one (latest wins). Follow-cursor and
 * synced scroll fire on every caret move and scroll tick: without this, requests piled up behind the server's
 * one-at-a-time jump queue until the LSP client's 12 s timeout dropped them, and their late answers were logged as
 * "Received a response for non-existent request".
 */
export function latestOnly<A, R>(send: (arg: A) => Promise<R>, superseded: R): (arg: A) => Promise<R> {
  let inFlight = false;
  let queued: { arg: A; resolve(r: R): void } | null = null;
  const run = async (arg: A): Promise<R> => {
    inFlight = true;
    try { return await send(arg); }
    finally {
      inFlight = false;
      const next = queued;
      queued = null;
      if (next) void run(next.arg).then(next.resolve);
    }
  };
  return (arg) => {
    if (!inFlight) return run(arg);
    queued?.resolve(superseded);
    return new Promise<R>((resolve) => { queued = { arg, resolve }; });
  };
}

const clickRequest = latestOnly(async (at: DocPoint): Promise<SourcePoint | null | undefined> => {
  const c = client();
  if (!c) return undefined;
  try {
    const r = await c.request<DocPoint, { uri: string; line: number; character: number } | null>("typstCollab/jumpFromClick", at);
    const path = r ? uriToPath(r.uri) : null;
    return r && path ? { path, line: r.line, character: r.character } : null;
  } catch { return undefined; }
}, null);

const cursorRequest = latestOnly(async (src: SourcePoint): Promise<DocPoint[] | undefined> => {
  const c = client();
  if (!c) return undefined;
  try {
    c.sync(); // tinymist must have the text the caret refers to
    const r = await c.request<{ uri: string; line: number; character: number }, DocPoint[] | null>("typstCollab/jumpFromCursor", { uri: pathToUri(src.path), line: src.line, character: src.character });
    return Array.isArray(r) ? r : undefined;
  } catch { return undefined; }
}, []);

/** Where in the sources is this point of the document? null = nothing there (or superseded); undefined = unavailable. */
export const sourceAt = (at: DocPoint) => clickRequest(at);

/** Where is this source position rendered? [] = nowhere (code, comment…, or superseded); undefined = mapping unavailable. */
export const pointsFor = (src: SourcePoint) => cursorRequest(src);
