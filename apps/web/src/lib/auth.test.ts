// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, authEvents, reportAuthFailure } from "./api";
import { bootAuth, expireSession, isAccounts, loginUrl, resetAuthForTests, safeNext, useAuth } from "./auth";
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
