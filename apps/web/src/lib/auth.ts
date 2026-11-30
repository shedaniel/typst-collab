import { create } from "zustand";
import type { AuthConfigInfo, AuthMe, AuthMode, AuthUser, GuestMe, ShowIps } from "@typst-collab/shared";
import { ApiError, apiJson, apiSend, authEvents, limitEvents } from "./api";
import { applyAccountIdentity, applyGuestIdentity, useIdentity } from "./identity";

/**
 * Accounts or not. The default state is `none` and booted-as-none: every component that renders without a boot (tests, a
 * server that predates auth) behaves exactly as before. `bootAuth()` asks the server once and may switch to `accounts`.
 */
export type AuthBoot = "loading" | "ready" | "error";

interface AuthState {
  boot: AuthBoot;
  mode: AuthMode;
  config: AuthConfigInfo | null;
  /** The signed-in account (accounts mode only). */
  me: AuthMe | null;
  /** A share-link guest (accounts mode, no account): never set together with `me`. */
  guest: GuestMe | null;
  /** The guest session was ended by the server (link revoked or expired, access gone). */
  ended: GuestEndReason | null;
  /** Why the boot failed (network), for the retry screen. */
  error: string | null;
}

/** Why a guest session ended: the server's reason string, or `unknown` when only a 401 told us. */
export type GuestEndReason = "revoked" | "expired" | "disabled" | "access-lost" | "unknown";

export const useAuth = create<AuthState>(() => ({ boot: "ready", mode: "none", config: null, me: null, guest: null, ended: null, error: null }));

export const isAccounts = () => useAuth.getState().mode === "accounts";
export const currentUser = (): AuthUser | null => useAuth.getState().me?.user ?? null;
export const isAdmin = () => currentUser()?.role === "admin";
export const isGuest = () => useAuth.getState().guest !== null;
export const currentGuest = (): GuestMe | null => useAuth.getState().guest;
/** Normalise whatever the server (or a websocket close reason) said into a known end reason. */
export const guestEndReason = (raw: string | null | undefined): GuestEndReason => (raw === "revoked" || raw === "expired" || raw === "disabled" || raw === "access-lost" ? raw : "unknown");
/** A guest's session or access is gone: show the friendly screen instead of a stream of failing requests. */
export function endGuestSession(reason: string | null | undefined) {
  const st = useAuth.getState();
  if (!st.guest || st.ended) return;
  useAuth.setState({ ended: guestEndReason(reason) });
}

/**
 * The share link the guest came in with is kept in this tab only (never localStorage): "Sign in" and "Copy to my account" need
 * it to come back through `/s/<token>` as an account. The server never returns it again.
 */
const tokenKey = (projectId: string) => `typst-collab:share:${projectId}`;
export function rememberShareToken(projectId: string, token: string) { try { sessionStorage.setItem(tokenKey(projectId), token); } catch { /* storage unavailable */ } }
export function shareTokenFor(projectId: string): string | null { try { return sessionStorage.getItem(tokenKey(projectId)); } catch { return null; } }
/** Display of other people's addresses: `none` mode shows them as before. */
export const showIps = (): ShowIps => useAuth.getState().config?.showIps ?? "everyone";
export const ipsVisible = () => showIps() !== "none";

/** A post-login destination: same-origin paths only (no scheme, no `//host`, no backslash tricks). */
export function safeNext(raw: string | null | undefined, fallback = "/"): string {
  if (!raw || typeof raw !== "string") return fallback;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || /[\u0000-\u001f]/.test(raw)) return fallback;
  if (/^\/(login|setup|register)(\/|\?|$)/.test(raw)) return fallback;
  return raw;
}

export const loginUrl = (next: string, reason?: "expired") => `/login?next=${encodeURIComponent(safeNext(next))}${reason ? `&reason=${reason}` : ""}`;

async function getJson<T>(url: string): Promise<{ status: number; body: T | null }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    let body: T | null = null;
    try { body = (await res.json()) as T; } catch { /* no body */ }
    // a rate limit on a read is waited out (as `request()` does), not shown as "can't reach the server"
    const wait = Number(res.headers.get("retry-after"));
    if (res.status === 429 && attempt < 2 && wait > 0 && wait <= 90) { // nothing else can start before this answers: wait it out, with the countdown on screen
      limitEvents.onRetry?.(new ApiError(429, "rate_limited", "Too many requests.", { retryAfterSec: wait }), wait);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    return { status: res.status, body };
  }
}

/** Ask the server which mode it runs in and who is signed in. A 404 means a server without auth: `none`. A network failure is not `none`. */
export async function bootAuth(): Promise<void> {
  useAuth.setState({ boot: "loading", error: null });
  let config: AuthConfigInfo | null = null;
  try {
    const r = await getJson<AuthConfigInfo>("/api/auth/config");
    if (r.status === 404) config = null;
    else if (r.status >= 200 && r.status < 300 && r.body && typeof r.body.mode === "string") config = r.body;
    else throw new Error(`The server answered ${r.status}`);
  } catch (e) {
    useAuth.setState({ boot: "error", error: e instanceof Error ? e.message : String(e) });
    return;
  }
  if (!config || config.mode === "none") {
    applyAccountIdentity(null);
    useAuth.setState({ boot: "ready", mode: "none", config, me: null, guest: null, ended: null });
    void useIdentity.getState().hydrate();
    return;
  }
  let me: AuthMe | null = null;
  let guest: GuestMe | null = null;
  try {
    const r = await getJson<AuthMe | GuestMe>("/api/auth/me");
    if (r.status === 200 && r.body && (r.body as GuestMe).kind === "guest") guest = r.body as GuestMe;
    else if (r.status === 200 && (r.body as AuthMe | null)?.user) me = r.body as AuthMe; // 401: not signed in (not an expiry)
    else if (r.status !== 401) throw new Error(`The server answered ${r.status}`);
  } catch (e) {
    useAuth.setState({ boot: "error", error: e instanceof Error ? e.message : String(e) });
    return;
  }
  if (me) applyAccountIdentity(me.user);
  else if (guest) applyGuestIdentity(guest);
  useAuth.setState({ boot: "ready", mode: "accounts", config, me, guest, ended: null });
}

/**
 * A request that never reports to the central 401/403 handler. The public pages (sign-in, share links, invites, registration)
 * use it: a 403 `setup_required` there must show a message, not bounce an anonymous visitor to the setup screen.
 */
export async function publicRequest<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json", Accept: "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).catch(() => { throw new ApiError(0, "network", "Can’t reach the server. Check your connection and try again."); });
  let data: unknown = null;
  try { data = await res.json(); } catch { /* none */ }
  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    const retry = Number(res.headers.get("retry-after"));
    throw new ApiError(res.status, e?.code ?? "http_error", e?.message ?? `${res.status} ${res.statusText}`, e?.details ?? (retry > 0 ? { retryAfterSec: retry } : undefined));
  }
  return data as T;
}
const post = <T,>(url: string, body?: unknown) => publicRequest<T>("POST", url, body);

/** Sign in. The caller then does a full page load (nothing from the signed-out page, such as memoised fetches, may survive). */
export async function login(username: string, password: string): Promise<{ me: AuthMe; mustChangePassword: boolean; setupRequired: boolean }> {
  const r = await post<{ user: AuthUser; mustChangePassword: boolean; setupRequired: boolean }>("/api/auth/login", { username, password });
  return { me: { kind: "user" as const, user: r.user, mustChangePassword: r.mustChangePassword, setupRequired: r.setupRequired }, mustChangePassword: r.mustChangePassword, setupRequired: r.setupRequired };
}

export async function changePassword(currentPassword: string, newPassword: string) {
  return post<{ ok: true; user: AuthUser; setupRequired: boolean }>("/api/auth/change-password", { currentPassword, newPassword });
}

export async function logout(): Promise<void> {
  try { await post("/api/auth/logout"); } catch { /* the cookie may already be gone */ }
  location.assign("/login");
}

export async function logoutEverywhere(): Promise<void> {
  try { await post("/api/auth/logout-all"); } catch { /* ignore */ }
  location.assign("/login");
}

let leaving = false;
/** A session ended (a 401 `unauthenticated` anywhere): sign-in again, then come back here. */
export function expireSession() {
  if (leaving || !isAccounts()) return;
  const here = location.pathname + location.search;
  if (/^\/(login|setup)(\/|\?|$)/.test(here)) return;
  leaving = true;
  location.assign(loginUrl(here, "expired"));
}

/** Re-read the public configuration (after an administrator changed a setting, so the whole app sees the new values). */
export async function refreshConfig(): Promise<void> {
  try {
    const r = await getJson<AuthConfigInfo>("/api/auth/config");
    if (r.status === 200 && r.body && typeof r.body.mode === "string") useAuth.setState({ config: r.body });
  } catch { /* keep the old values */ }
}

/** Registration (invite or open): the server signs the new account in. The caller does a full page load afterwards. */
export interface Registered { user: AuthUser; joinedProject: { id: string; name: string; role: string } | null }
export async function registerAccount(input: { username: string; displayName?: string; password: string }, inviteToken?: string): Promise<Registered> {
  const url = inviteToken ? `/api/invites/${encodeURIComponent(inviteToken)}/register` : "/api/auth/register";
  const r = await post<{ user: AuthUser; joinedProject?: Registered["joinedProject"] }>(url, input);
  return { user: r.user, joinedProject: r.joinedProject ?? null };
}

/**
 * Change the signed-in account's (or guest's) own name, icon and colour. Presets only (the server refuses anything else). The
 * store, the identity and every avatar follow at once; the server re-stamps the open sockets and the `authors` map itself.
 */
export async function updateProfile(patch: { displayName?: string; icon?: string; color?: string }): Promise<void> {
  const r = await apiJson<AuthMe | GuestMe>("/api/auth/me", apiSend("PATCH", patch));
  if ((r as GuestMe).kind === "guest") {
    const g = r as GuestMe;
    applyGuestIdentity(g);
    useAuth.setState({ guest: g });
  } else if ((r as AuthMe).user) {
    const m = r as AuthMe;
    applyAccountIdentity(m.user);
    useAuth.setState({ me: { ...(useAuth.getState().me ?? m), user: m.user } });
  }
}

authEvents.onFailure = (e) => {
  if (!isAccounts()) return;
  if (isGuest()) {
    // a guest has no sign-in page to be sent to: the link is the credential, so say what happened to it
    if (e.status === 401 || e.code === "link_gone") endGuestSession((e.details as { reason?: string } | undefined)?.reason ?? "unknown");
    return;
  }
  if (e.status === 401 && e.code === "unauthenticated") expireSession();
  else if (e.status === 403 && (e.code === "setup_required" || e.code === "password_change_required") && !leaving) {
    if (/^\/setup(\/|\?|$)/.test(location.pathname)) return;
    leaving = true;
    location.assign(`/setup?next=${encodeURIComponent(safeNext(location.pathname + location.search))}`);
  }
};

/** Test helper: back to the factory state (`none`, booted). */
export function resetAuthForTests() { leaving = false; applyAccountIdentity(null); useAuth.setState({ boot: "ready", mode: "none", config: null, me: null, guest: null, ended: null, error: null }); }
