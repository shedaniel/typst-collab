import { create } from "zustand";
import { safeColor, safeIcon, safeName } from "./identitySafe";
import { randomIdentity, AVATAR_ICONS, IDENTITY_COLORS, type ClientIdentity, type SessionInfo } from "@typst-collab/shared";

const STORAGE_KEY = "typst-collab:identity";

/** A stable per-browser author id: attribution is keyed by it, so renames and colour changes never split one person in two. */
const newAuthorId = () => `h:${(crypto.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/-/g, "").slice(0, 16)}`;
/** Display names: 1 to 32 characters. */
export const NAME_MAX = 32;

function readStored(): (ClientIdentity & { authorId?: string }) | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<ClientIdentity>;
    if (typeof v.name === "string" && typeof v.icon === "string" && typeof v.color === "string") {
      return { name: safeName(v.name), icon: safeIcon(v.icon), color: safeColor(v.color), kind: "human", authorId: (v as { authorId?: string }).authorId };
    }
  } catch {
    /* storage unavailable or corrupt: fall through to a fresh identity */
  }
  return null;
}

function persist(identity: ClientIdentity) {
  if (account) return; // the account owns it
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ name: identity.name, icon: identity.icon, color: identity.color, authorId: authorId() }));
  } catch {
    /* non-fatal */
  }
}

interface IdentityState {
  /** Local identity. `ip` is filled in once /api/session answers. */
  identity: ClientIdentity;
  ready: boolean;
  setName(name: string): void;
  reroll(parts: "icon" | "color" | "all", taken?: Iterable<string>): void;
  setIcon(icon: string): void;
  setColor(color: string): void;
  /** Called once at startup: asks the server for our IP (and an identity if we have none). */
  hydrate(): Promise<void>;
}

const initial = readStored();
let currentAuthorId: string = initial?.authorId ?? newAuthorId();
/** This browser's stable author id (created once, persisted with the identity). */
export const authorId = () => account?.authorId ?? currentAuthorId;

/**
 * Accounts mode: the identity (name, icon, colour) and the author id (`u:<userId>`) belong to the account. Nothing here is ever
 * written to localStorage, so `none` mode and the stored random identity are unaffected.
 */
let account: { authorId: string; guest: boolean; sessionId?: string } | null = null;
export function applyAccountIdentity(u: { id: string; displayName: string; icon: string; color: string } | null) {
  account = u ? { authorId: `u:${u.id}`, guest: false } : null;
  if (u) useIdentity.setState((s) => ({ identity: { ...s.identity, name: u.displayName, icon: u.icon, color: u.color, kind: "human" }, ready: true }));
}
/** A share-link guest: the name, icon and colour of the guest session, the server's author id (`g:<link>:<name>`) and the session id that makes a comment editable by its author. */
export function applyGuestIdentity(g: { name: string; icon: string; color: string; authorId: string; sessionId: string } | null) {
  account = g ? { authorId: g.authorId, guest: true, sessionId: g.sessionId } : null;
  if (g) useIdentity.setState((s) => ({ identity: { ...s.identity, name: g.name, icon: g.icon, color: g.color, kind: "human" }, ready: true }));
}
export const isAccountIdentity = () => account !== null;
/** The id of this guest session (guests only): "is this comment mine?" compares it, never the display name. */
export const guestSessionId = () => (account?.guest ? account.sessionId ?? null : null);
export const isGuestIdentity = () => account?.guest === true;
if (initial && !initial.authorId) persist({ name: initial.name, icon: initial.icon, color: initial.color }); // older identity: give it its stable id now

export const useIdentity = create<IdentityState>((set, get) => ({
  identity: initial ? { name: initial.name, icon: initial.icon, color: initial.color, kind: "human" as const } : randomIdentity(),
  ready: false,
  setName(name) {
    if (account) return;
    const clean = name.trim().slice(0, NAME_MAX);
    if (!clean) return;
    const identity = { ...get().identity, name: clean };
    persist(identity);
    set({ identity });
  },
  setIcon(icon) {
    if (account) return;
    const identity = { ...get().identity, icon };
    persist(identity);
    set({ identity });
  },
  setColor(color) {
    if (account) return;
    const identity = { ...get().identity, color };
    persist(identity);
    set({ identity });
  },
  reroll(parts, taken = []) {
    if (account) return;
    const cur = get().identity;
    const fresh = randomIdentity(taken);
    const next: ClientIdentity = {
      ...cur,
      ...(parts === "all" ? { name: fresh.name, icon: fresh.icon, color: fresh.color } : {}),
      ...(parts === "icon" ? { icon: fresh.icon } : {}),
      ...(parts === "color" ? { color: pickOther(IDENTITY_COLORS, cur.color) } : {}),
    };
    persist(next);
    set({ identity: next });
  },
  async hydrate() {
    if (account) return;
    try {
      const res = await fetch("/api/session");
      if (res.ok) {
        const session = (await res.json()) as SessionInfo;
        const stored = readStored();
        const base = stored ?? session.identity;
        const identity = { name: base.name, icon: base.icon, color: base.color, ip: session.identity.ip, kind: "human" as const };
        if (!stored) persist(identity);
        set({ identity, ready: true });
        return;
      }
    } catch {
      /* offline: keep the local identity */
    }
    set({ ready: true });
  },
}));

function pickOther<T>(list: readonly T[], current: T): T {
  const rest = list.filter((x) => x !== current);
  return rest[Math.floor(Math.random() * rest.length)] ?? current;
}

export const isKnownIcon = (icon: string) => icon === "robot" || (AVATAR_ICONS as readonly string[]).includes(icon);

/** Headers that attribute REST mutations to this browser session. */
export function identityHeaders(): Record<string, string> {
  const { identity } = useIdentity.getState();
  return {
    "X-Collab-Name": encodeURIComponent(identity.name),
    "X-Collab-Icon": encodeURIComponent(identity.icon),
    "X-Collab-Color": encodeURIComponent(identity.color),
  };
}
