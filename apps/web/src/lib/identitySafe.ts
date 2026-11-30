import { AGENT_ICON, AVATAR_ICONS } from "@typst-collab/shared";

/**
 * Identities (name, avatar icon, colour) reach this app from places that other people can write: awareness, the shared `authors`
 * map, comment authors, all inside the Y.Doc. They end up in inline CSS (cursors, tints, avatars, thread marks) and in the DOM, so
 * every one is reduced to a strict token before use: a colour is `#rrggbb` and nothing else (no `url()`, no `;`, no `var()`), an icon
 * is one of the preset icons, a name is plain text without control or direction-override characters, capped in length.
 */
export const SAFE_COLOR_FALLBACK = "#64748b";
export const NAME_CAP = 64;

const HEX6 = /^#[0-9a-fA-F]{6}$/;
const ICONS: ReadonlySet<string> = new Set([...AVATAR_ICONS, AGENT_ICON]);
// C0/C1 controls, line/paragraph separators, bidi embeddings, overrides and isolates, zero-width and BOM characters
const UNSAFE_TEXT = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u2069\\ufeff]", "g");

export const isSafeColor = (c: unknown): c is string => typeof c === "string" && HEX6.test(c);
export const safeColor = (c: unknown, fallback = SAFE_COLOR_FALLBACK): string => (isSafeColor(c) ? c : fallback);
/** The translucent variant y-codemirror.next draws behind a remote selection (`#rrggbb` + alpha), derived, never taken from data. */
export const lightOf = (color: string): string => `${safeColor(color)}33`;
export const safeIcon = (i: unknown, fallback = "otter"): string => (typeof i === "string" && ICONS.has(i) ? i : fallback);
export function safeName(n: unknown, fallback = "Someone"): string {
  if (typeof n !== "string") return fallback;
  const t = n.replace(UNSAFE_TEXT, "").replace(/\s+/g, " ").trim().slice(0, NAME_CAP).trim();
  return t || fallback;
}

/** A copy with the three display fields made safe (everything else is kept as is). */
export function safeIdentity<T extends { name?: unknown; icon?: unknown; color?: unknown }>(x: T): T & { name: string; icon: string; color: string } {
  return { ...x, name: safeName(x.name), icon: safeIcon(x.icon), color: safeColor(x.color) };
}

/** A remote awareness `user`, made safe; returns null when it already is (so nothing needs replacing). `colorLight` is always derived, never kept. */
export function saneAwarenessUser(u: Record<string, unknown>): Record<string, unknown> | null {
  const color = safeColor(u.color);
  if (u.name === safeName(u.name) && u.icon === safeIcon(u.icon) && u.color === color && u.colorLight === lightOf(color)) return null;
  return { ...u, name: safeName(u.name), icon: safeIcon(u.icon), color, colorLight: lightOf(color) };
}
