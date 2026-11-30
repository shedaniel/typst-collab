import { AVATAR_ICONS, getAuthors, IDENTITY_COLORS, type ClientIdentity } from "@typst-collab/shared";
import { ValidationError } from "../core/errors";
import type { DocManager } from "../core/docs";

/**
 * A profile change (name / icon / colour, and for guests the name inside `g:<linkId>:<name>`) is mirrored into the `authors` map of every
 * loaded project document: the entries written for that author (`id === oldAuthorId`) get the new name, icon, colour and id. Documents
 * that are not loaded keep the old values until the web app rewrites its entry on the next edit.
 */
export function syncAuthors(docs: DocManager, oldAuthorId: string | undefined, identity: ClientIdentity): number {
  if (!oldAuthorId) return 0;
  let n = 0;
  for (const l of docs.loaded()) {
    const authors = getAuthors(l.doc);
    const hits = [...authors.entries()].filter(([, a]) => a.id === oldAuthorId);
    if (!hits.length) continue;
    docs.transact(l, "server", undefined, () => {
      for (const [key, a] of hits) authors.set(key, { ...a, id: identity.authorId ?? a.id, name: identity.name, icon: identity.icon, color: identity.color });
    }, { serverClient: true });
    n += hits.length;
  }
  return n;
}

/** On connect: bring the `authors` entries of this account in the (just loaded) document up to date with its current profile. */
export function refreshAuthorsOnConnect(docs: DocManager, l: Parameters<DocManager["transact"]>[0], identity: ClientIdentity): void {
  if (!identity.authorId || identity.guest) return;
  const authors = getAuthors(l.doc);
  const stale = [...authors.entries()].filter(([, a]) => a.id === identity.authorId && (a.name !== identity.name || a.icon !== identity.icon || a.color !== identity.color));
  if (!stale.length) return;
  docs.transact(l, "server", undefined, () => { for (const [key, a] of stale) authors.set(key, { ...a, name: identity.name, icon: identity.icon, color: identity.color }); }, { serverClient: true });
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Display names are free text: trimmed, 1-32 characters, no control characters. Throws a 400 otherwise. */
export function validDisplayName(raw: string): string {
  const name = raw.trim();
  const len = [...name].length;
  if (len < 1) throw new ValidationError("display name must not be empty");
  if (len > 32) throw new ValidationError("display name is limited to 32 characters");
  if (CONTROL.test(name)) throw new ValidationError("display name must not contain control characters");
  return name;
}

/** Icons and colours are presets only: the shared avatar list (never the agent's robot) and the shared identity palette. No hex values, no URLs. */
export function validIcon(icon: string): string {
  if (!(AVATAR_ICONS as readonly string[]).includes(icon)) throw new ValidationError(`icon must be one of the preset avatars: ${AVATAR_ICONS.join(", ")}`);
  return icon;
}
export function validColor(color: string): string {
  const c = color.trim().toLowerCase();
  if (!(IDENTITY_COLORS as readonly string[]).includes(c)) throw new ValidationError(`color must be one of the preset colours: ${IDENTITY_COLORS.join(", ")}`);
  return c;
}
