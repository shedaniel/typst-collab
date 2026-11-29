// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, authEvents, limitEvents, reportAuthFailure } from "./api";
import { bootAuth, endGuestSession, expireSession, isAccounts, isGuest, loginUrl, refreshConfig, rememberShareToken, resetAuthForTests, safeNext, shareTokenFor, updateProfile, useAuth } from "./auth";
import { authorId, isAccountIdentity, useIdentity } from "./identity";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } }));
const user = { id: "u1", username: "ada", displayName: "Ada", role: "user", icon: "fox", color: "#123456", mustChangePassword: false, createdAt: 1, lastLoginAt: null };
const accountsConfig = { mode: "accounts", registration: "closed", setupRequired: false, guestEditLinks: true, showIps: "everyone", version: "1" };

let assign: ReturnType<typeof vi.fn>;
beforeEach(() => {
  resetAuthForTests();
  localStorage.clear();
  assign = vi.fn();
  Object.defineProperty(window, "location", { value: { ...window.location, assign, pathname: "/p/abc", search: "?file=a.typ", origin: "http://localhost" }, writable: true, configurable: true });
});
afterEach(() => { vi.unstubAllGlobals(); resetAuthForTests(); });

describe("the default is `none`", () => {
  it("behaves as before without any boot", () => {
    expect(useAuth.getState()).toMatchObject({ boot: "ready", mode: "none", me: null });
    expect(isAccounts()).toBe(false);
    expect(isAccountIdentity()).toBe(false);
  });
});

describe("bootAuth", () => {
  it("a server without /api/auth/config (404) means none, and identity hydrates as before", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => (url.includes("/api/auth/config") ? json(404, { error: { code: "not_found", message: "x" } }) : json(200, { identity: { name: "Swift Otter", icon: "otter", color: "#111", kind: "human" } }))));
    await bootAuth();
    expect(useAuth.getState()).toMatchObject({ boot: "ready", mode: "none" });
  });
  it("mode none from the server: no login, no account identity", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => (url.includes("/api/auth/config") ? json(200, { ...accountsConfig, mode: "none" }) : json(200, { identity: { name: "Swift Otter", icon: "otter", color: "#111", kind: "human" } }))));
    await bootAuth();
    expect(isAccounts()).toBe(false);
    expect(useAuth.getState().me).toBeNull();
  });
  it("accounts + a valid session: the account becomes the identity, with a stable `u:` author id, and nothing touches localStorage", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => (url.includes("/config") ? json(200, accountsConfig) : json(200, { user, mustChangePassword: false, setupRequired: false }))));
    await bootAuth();
    expect(isAccounts()).toBe(true);
    expect(useAuth.getState().me?.user.username).toBe("ada");
    expect(useIdentity.getState().identity).toMatchObject({ name: "Ada", icon: "fox", color: "#123456" });
    expect(authorId()).toBe("u:u1");
    expect(localStorage.getItem("typst-collab:identity")).toBeNull();
    // the account owns the identity: local setters do nothing
    useIdentity.getState().setName("Someone else");
    expect(useIdentity.getState().identity.name).toBe("Ada");
    expect(localStorage.getItem("typst-collab:identity")).toBeNull();
  });
  it("accounts + 401 on /me is 'not signed in', not an error", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => (url.includes("/config") ? json(200, accountsConfig) : json(401, { error: { code: "unauthenticated", message: "no" } }))));
    await bootAuth();
    expect(useAuth.getState()).toMatchObject({ boot: "ready", mode: "accounts", me: null });
  });
  it("a network failure is a retry screen, never none and never login", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))));
    await bootAuth();
    expect(useAuth.getState()).toMatchObject({ boot: "error", mode: "none" });
    expect(useAuth.getState().error).toMatch(/Failed to fetch/);
  });
  it("a server error on config is also a retry, not none", async () => {
    vi.stubGlobal("fetch", vi.fn(() => json(502, {})));
    await bootAuth();
    expect(useAuth.getState().boot).toBe("error");
  });
});

describe("session expiry (401 anywhere)", () => {
  beforeEach(() => useAuth.setState({ mode: "accounts", me: { user: user as never, mustChangePassword: false, setupRequired: false } }));
  it("sends `unauthenticated` to login with a return URL", () => {
    reportAuthFailure(new ApiError(401, "unauthenticated", "x"));
    expect(assign).toHaveBeenCalledWith("/login?next=%2Fp%2Fabc%3Ffile%3Da.typ&reason=expired");
  });
  it("does not treat a failed login (invalid_credentials) as an expiry", () => {
    reportAuthFailure(new ApiError(401, "invalid_credentials", "x"));
    expect(assign).not.toHaveBeenCalled();
  });
  it("a forced password change goes to /setup", () => {
    reportAuthFailure(new ApiError(403, "password_change_required", "x"));
    expect(assign).toHaveBeenCalledWith("/setup?next=%2Fp%2Fabc%3Ffile%3Da.typ");
  });
  it("only once, and never from /login itself", () => {
    expireSession(); expireSession();
    expect(assign).toHaveBeenCalledTimes(1);
  });
  it("in none mode nothing happens", () => {
    resetAuthForTests();
    reportAuthFailure(new ApiError(401, "unauthenticated", "x"));
    expect(assign).not.toHaveBeenCalled();
    expect(authEvents.onFailure).toBeTypeOf("function");
  });
});

describe("return URLs are same-origin paths only", () => {
  it.each([["/p/abc?file=a.typ", "/p/abc?file=a.typ"], ["/", "/"], ["https://evil.example", "/"], ["//evil.example", "/"], ["/\\evil.example", "/"], ["javascript:alert(1)", "/"], ["", "/"], [null, "/"], ["/login?next=/x", "/"], ["/setup", "/"]])("safeNext(%j) = %j", (raw, out) => {
    expect(safeNext(raw as string | null)).toBe(out);
  });
  it("builds the login URL with the encoded return path", () => {
    expect(loginUrl("/p/abc?x=1")).toBe("/login?next=%2Fp%2Fabc%3Fx%3D1");
    expect(loginUrl("//evil.example")).toBe("/login?next=%2F");
  });
});

const guest = { kind: "guest", project: { id: "p1", name: "Thesis" }, role: "commenter", linkId: "l1", name: "Gina", icon: "fox", color: "#123456", authorId: "g:l1:Gina", sessionId: "s-1", allowClone: false, setupRequired: false };

describe("a share-link guest", () => {
  const bootAsGuest = async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => (url.includes("/config") ? json(200, accountsConfig) : json(200, guest))));
    await bootAuth();
  };
  it("boots as a guest, not as a signed-out visitor: no account, the guest's author id and session", async () => {
    await bootAsGuest();
    expect(useAuth.getState()).toMatchObject({ boot: "ready", mode: "accounts", me: null });
    expect(isGuest()).toBe(true);
    expect(authorId()).toBe("g:l1:Gina");
    expect(useIdentity.getState().identity).toMatchObject({ name: "Gina", icon: "fox", color: "#123456" });
    expect(localStorage.getItem("typst-collab/identity")).toBeNull();
    expect(localStorage.getItem("typst-collab:identity")).toBeNull();
  });
  it("a 401 for a guest is the end of the link, not a trip to the sign-in page", async () => {
    await bootAsGuest();
    reportAuthFailure(new ApiError(401, "unauthenticated", "x"));
    expect(assign).not.toHaveBeenCalled();
    expect(useAuth.getState().ended).toBe("unknown");
  });
  it("the server's reason is kept (a socket close or the activity stream tells revoked from expired)", async () => {
    await bootAsGuest();
    endGuestSession("expired");
    endGuestSession("revoked"); // the first reason stands
    expect(useAuth.getState().ended).toBe("expired");
  });
  it("an unknown reason string becomes `unknown`; accounts are not guests, so nothing is ended", async () => {
    await bootAsGuest(); endGuestSession("weird text"); expect(useAuth.getState().ended).toBe("unknown");
    resetAuthForTests(); useAuth.setState({ mode: "accounts" }); endGuestSession("revoked"); expect(useAuth.getState().ended).toBeNull();
  });
  it("renaming changes the guest's author id with the name", async () => {
    await bootAsGuest();
    vi.stubGlobal("fetch", vi.fn(() => json(200, { ...guest, name: "Gina G", authorId: "g:l1:Gina G" })));
    await updateProfile({ displayName: "Gina G" });
    expect(useAuth.getState().guest?.name).toBe("Gina G");
    expect(authorId()).toBe("g:l1:Gina G");
    expect(useIdentity.getState().identity.name).toBe("Gina G");
  });
  it("the link is remembered for this tab only", () => {
    rememberShareToken("p1", "tok");
    expect(shareTokenFor("p1")).toBe("tok");
    expect(shareTokenFor("p2")).toBeNull();
    expect(localStorage.length).toBe(0);
  });
});

describe("profile and configuration", () => {
  it("an account's profile change reaches the store, the identity and nothing in localStorage", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => (url.includes("/config") ? json(200, accountsConfig) : json(200, { user, mustChangePassword: false, setupRequired: false }))));
    await bootAuth();
    vi.stubGlobal("fetch", vi.fn((_u: string, init?: RequestInit) => { expect(init?.method).toBe("PATCH"); expect(JSON.parse(init?.body as string)).toEqual({ color: "#abcdef" }); return json(200, { kind: "user", user: { ...user, color: "#abcdef" }, mustChangePassword: false, setupRequired: false }); }));
    await updateProfile({ color: "#abcdef" });
    expect(useAuth.getState().me?.user.color).toBe("#abcdef");
    expect(useIdentity.getState().identity.color).toBe("#abcdef");
    expect(authorId()).toBe("u:u1");
    expect(localStorage.getItem("typst-collab:identity")).toBeNull();
  });
  it("refreshConfig picks up a changed setting without a reload", async () => {
    vi.stubGlobal("fetch", vi.fn(() => json(200, { ...accountsConfig, registration: "open" })));
    await refreshConfig();
    expect(useAuth.getState().config?.registration).toBe("open");
  });
  it("`/register` is not a post-login destination", () => { expect(safeNext("/register")).toBe("/"); });
});

describe("boot under a rate limit", () => {
  it("waits out a 429 on the configuration read (with the countdown told to the UI) instead of showing 'can't reach the server'", async () => {
    vi.useFakeTimers();
    try {
      const told: number[] = []; const prev = limitEvents.onRetry; limitEvents.onRetry = (_e, s) => told.push(s);
      const f = vi.fn().mockImplementationOnce(() => json(429, { error: { code: "rate_limited", message: "x" } }, { "retry-after": "20" })).mockImplementation((url: string) => (url.includes("/config") ? json(200, { ...accountsConfig, mode: "none" }) : json(200, { identity: { name: "Swift Otter", icon: "otter", color: "#111", kind: "human" } })));
      vi.stubGlobal("fetch", f);
      const p = bootAuth();
      await vi.advanceTimersByTimeAsync(19_000); expect(useAuth.getState().boot).toBe("loading");
      await vi.advanceTimersByTimeAsync(2_000); await p;
      expect(useAuth.getState()).toMatchObject({ boot: "ready", mode: "none" }); expect(told).toEqual([20]);
      limitEvents.onRetry = prev;
    } finally { vi.useRealTimers(); }
  });
});
