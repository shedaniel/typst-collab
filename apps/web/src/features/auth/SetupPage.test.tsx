// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAuthForTests, useAuth } from "~/lib/auth";
import { LoginPage, loginErrorMessage } from "./LoginPage";
import { SetupPage } from "./SetupPage";
import { ApiError } from "~/lib/api";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement; let root: Root; let assign: ReturnType<typeof vi.fn>;
const user = { id: "u1", username: "admin", displayName: "Administrator", role: "admin", icon: "fox", color: "#123456", mustChangePassword: true, createdAt: 1, lastLoginAt: null };
const render = (el: React.ReactElement, url = "/setup?next=%2Fp%2Fabc") => act(() => { root.render(<MemoryRouter initialEntries={[url]}>{el}</MemoryRouter>); });
const setValue = (el: HTMLInputElement, v: string) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v); act(() => { el.dispatchEvent(new Event("input", { bubbles: true })); }); };
const byId = (id: string) => document.getElementById(id) as HTMLInputElement;
const submit = async () => { await act(async () => { document.querySelector<HTMLButtonElement>("button[type=submit]")!.click(); await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); }); };

beforeEach(() => {
  resetAuthForTests();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  assign = vi.fn();
  Object.defineProperty(window, "location", { value: { ...window.location, assign, pathname: "/setup", search: "" }, writable: true, configurable: true });
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); resetAuthForTests(); });

describe("the forced setup screen", () => {
  beforeEach(() => useAuth.setState({ mode: "accounts", me: { user: user as never, mustChangePassword: true, setupRequired: true } }));

  it("explains why, and lists the default-password reason for the admin", () => {
    render(<SetupPage />);
    expect(host.textContent).toMatch(/default administrator password/);
    expect(host.textContent).toMatch(/at least 10 characters/);
  });
  it("refuses a short or mismatched password without calling the server", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    render(<SetupPage />);
    setValue(byId("setup-cur"), "admin"); setValue(byId("setup-new"), "short"); setValue(byId("setup-again"), "short");
    await submit();
    expect(host.querySelector(".authx__error")?.textContent).toMatch(/at least 10/);
    setValue(byId("setup-new"), "a-long-password-1"); setValue(byId("setup-again"), "a-long-password-2");
    await submit();
    expect(host.textContent).toMatch(/do not match/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("shows a strength hint as you type", () => {
    render(<SetupPage />);
    setValue(byId("setup-new"), "correct horse battery staple");
    expect(host.querySelector(".strength")?.textContent).toMatch(/Strong/);
  });
  it("changes the password and continues to the page it came from (a full load)", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ ok: true, user, setupRequired: false }), { status: 200, headers: { "content-type": "application/json" } })));
    vi.stubGlobal("fetch", fetchMock);
    render(<SetupPage />);
    setValue(byId("setup-cur"), "admin"); setValue(byId("setup-new"), "Garden-window-4821"); setValue(byId("setup-again"), "Garden-window-4821");
    await submit();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/change-password");
    expect(JSON.parse(init.body as string)).toEqual({ currentPassword: "admin", newPassword: "Garden-window-4821" });
    expect(assign).toHaveBeenCalledWith("/p/abc");
  });
  it("says why the server refused a password", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify({ error: { code: "weak_password", message: "x", details: { reason: "too_common" } } }), { status: 400, headers: { "content-type": "application/json" } }))));
    render(<SetupPage />);
    setValue(byId("setup-cur"), "admin"); setValue(byId("setup-new"), "password1234"); setValue(byId("setup-again"), "password1234");
    await submit();
    expect(host.querySelector(".authx__error")?.textContent).toMatch(/too common/i);
    expect(assign).not.toHaveBeenCalled();
  });
  it("ignores a hostile return URL", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify({ ok: true, user, setupRequired: false }), { status: 200, headers: { "content-type": "application/json" } }))));
    render(<SetupPage />, "/setup?next=https%3A%2F%2Fevil.example");
    setValue(byId("setup-cur"), "admin"); setValue(byId("setup-new"), "Garden-window-4821"); setValue(byId("setup-again"), "Garden-window-4821");
    await submit();
    expect(assign).toHaveBeenCalledWith("/");
  });
});

describe("login errors", () => {
  it("never says whether the username exists", () => {
    expect(loginErrorMessage(new ApiError(401, "invalid_credentials", "whatever the server said")).text).toBe("That username and password don’t match.");
  });
  it("lockout reads the retry delay", () => {
    expect(loginErrorMessage(new ApiError(429, "too_many_attempts", "x", { retryAfterSec: 90 }))).toEqual({ text: "Too many sign-in attempts.", retryAfter: 90 });
  });
  it("a signed-in visitor on /login is sent on", () => {
    useAuth.setState({ mode: "accounts", me: { user: { ...user, mustChangePassword: false } as never, mustChangePassword: false, setupRequired: false } });
    render(<LoginPage />, "/login?next=%2Fp%2Fabc");
    expect(host.querySelector("#login-user")).toBeNull();
  });
});
