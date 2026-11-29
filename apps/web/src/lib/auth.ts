import { create } from "zustand";
import type { AuthConfigInfo, AuthMe, AuthMode, AuthUser, ShowIps } from "@typst-collab/shared";
import { ApiError, authEvents } from "./api";
import { applyAccountIdentity, useIdentity } from "./identity";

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
  /** Why the boot failed (network), for the retry screen. */
  error: string | null;
}

export const useAuth = create<AuthState>(() => ({ boot: "ready", mode: "none", config: null, me: null, error: null }));

export const isAccounts = () => useAuth.getState().mode === "accounts";
export const currentUser = (): AuthUser | null => useAuth.getState().me?.user ?? null;
export const isAdmin = () => currentUser()?.role === "admin";
/** Display of other people's addresses: `none` mode shows them as before. */
export const showIps = (): ShowIps => useAuth.getState().config?.showIps ?? "everyone";
export const ipsVisible = () => showIps() !== "none";

/** A post-login destination: same-origin paths only (no scheme, no `//host`, no backslash tricks). */
export function safeNext(raw: string | null | undefined, fallback = "/"): string {
  if (!raw || typeof raw !== "string") return fallback;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || /[\u0000-\u001f]/.test(raw)) return fallback;
  if (/^\/(login|setup)(\/|\?|$)/.test(raw)) return fallback;
  return raw;
}

export const loginUrl = (next: string, reason?: "expired") => `/login?next=${encodeURIComponent(safeNext(next))}${reason ? `&reason=${reason}` : ""}`;

async function getJson<T>(url: string): Promise<{ status: number; body: T | null }> {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  let body: T | null = null;
  try { body = (await res.json()) as T; } catch { /* no body */ }
  return { status: res.status, body };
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
    useAuth.setState({ boot: "ready", mode: "none", config, me: null });
    void useIdentity.getState().hydrate();
    return;
  }
  let me: AuthMe | null = null;
  try {
    const r = await getJson<AuthMe>("/api/auth/me");
    if (r.status === 200 && r.body?.user) me = r.body; // 401: not signed in (not an expiry)
    else if (r.status !== 401) throw new Error(`The server answered ${r.status}`);
  } catch (e) {
    useAuth.setState({ boot: "error", error: e instanceof Error ? e.message : String(e) });
    return;
  }
  if (me) applyAccountIdentity(me.user);
  useAuth.setState({ boot: "ready", mode: "accounts", config, me });
}

async function post<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data: unknown = null;
  try { data = await res.json(); } catch { /* none */ }
  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    const retry = Number(res.headers.get("retry-after"));
    throw new ApiError(res.status, e?.code ?? "http_error", e?.message ?? `${res.status} ${res.statusText}`, e?.details ?? (retry > 0 ? { retryAfterSec: retry } : undefined));
  }
  return data as T;
}

/** Sign in. The caller then does a full page load (nothing from the signed-out page, such as memoised fetches, may survive). */
export async function login(username: string, password: string): Promise<{ me: AuthMe; mustChangePassword: boolean; setupRequired: boolean }> {
  const r = await post<{ user: AuthUser; mustChangePassword: boolean; setupRequired: boolean }>("/api/auth/login", { username, password });
  return { me: { user: r.user, mustChangePassword: r.mustChangePassword, setupRequired: r.setupRequired }, mustChangePassword: r.mustChangePassword, setupRequired: r.setupRequired };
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

authEvents.onFailure = (e) => {
  if (!isAccounts()) return;
  if (e.status === 401 && e.code === "unauthenticated") expireSession();
  else if (e.status === 403 && (e.code === "setup_required" || e.code === "password_change_required") && !leaving) {
    if (/^\/setup(\/|\?|$)/.test(location.pathname)) return;
    leaving = true;
    location.assign(`/setup?next=${encodeURIComponent(safeNext(location.pathname + location.search))}`);
  }
};

/** Test helper: back to the factory state (`none`, booted). */
export function resetAuthForTests() { leaving = false; applyAccountIdentity(null); useAuth.setState({ boot: "ready", mode: "none", config: null, me: null, error: null }); }
