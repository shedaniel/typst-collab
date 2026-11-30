// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AVATAR_ICONS, IDENTITY_COLORS } from "@typst-collab/shared";
import { resetAuthForTests, useAuth } from "~/lib/auth";
import { GuestEntryPage } from "./GuestEntryPage";
import { InvitePage } from "./InvitePage";
import { ProfileEditor } from "./ProfileEditor";
import { SettingsPanel } from "./AdminSettings";
import { ShareDialog } from "./ShareDialog";
import { Gate } from "./Gate";
import { GuestEnded } from "./AccessScreens";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ||= function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ||= function (this: HTMLDialogElement) { this.removeAttribute("open"); };

let host: HTMLDivElement; let root: Root; let assign: ReturnType<typeof vi.fn>;
type Call = [string, RequestInit | undefined];
const res = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)); }); };
const render = async (el: React.ReactElement, url = "/") => { await act(async () => { root.render(<MemoryRouter initialEntries={[url]}>{el}</MemoryRouter>); }); await flush(); };
const setValue = (el: HTMLInputElement | HTMLSelectElement, v: string) => {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
  act(() => { el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
};
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click(); }); await flush(); };
const byText = (sel: string, re: RegExp) => [...document.querySelectorAll<HTMLElement>(sel)].find((e) => re.test(e.textContent ?? ""));
const info = (o: Record<string, unknown> = {}) => ({ project: { id: "p1", name: "Thesis", mainFile: "main.typ", fileCount: 3, updatedAt: Date.now() }, role: "editor", requireAccount: false, allowClone: false, label: null, signedIn: false, alreadyHasAccess: false, ...o });
const calls = (f: ReturnType<typeof vi.fn>) => f.mock.calls as unknown as Call[];

beforeEach(() => {
  resetAuthForTests();
  useAuth.setState({ mode: "accounts", config: { mode: "accounts", registration: "closed", setupRequired: false, guestEditLinks: true, guestExport: true, usersCanInvite: false, showIps: "everyone", version: "1" } });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  assign = vi.fn(); sessionStorage.clear();
  Object.defineProperty(window, "location", { value: { ...window.location, assign, pathname: "/s/tok", search: "", origin: "http://localhost" }, writable: true, configurable: true });
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); resetAuthForTests(); });

describe("the share-link entry page", () => {
  const entry = (url = "/s/tok") => render(<Routes><Route path="/s/:token" element={<GuestEntryPage />} /><Route path="/p/:id" element={<p>project</p>} /></Routes>, url);

  it("looks the link up without joining, names the project and what the link allows", async () => {
    const f = vi.fn(() => res(200, info())); vi.stubGlobal("fetch", f);
    await entry();
    expect(f).toHaveBeenCalledTimes(1);
    expect(calls(f)[0]![0]).toBe("/api/shares/resolve");
    expect(host.textContent).toMatch(/Thesis/);
    expect(host.textContent).toMatch(/edit this project/);
    expect(host.querySelector("#entry-name")).not.toBeNull();
  });
  it("joins as a guest with the chosen name, remembers the link in this tab only, and does a full page load", async () => {
    const f = vi.fn((url: string) => (url.endsWith("/join") ? res(200, { ok: true, kind: "guest", projectId: "p1", role: "editor", name: "Gina" }) : res(200, info())));
    vi.stubGlobal("fetch", f);
    await entry();
    setValue(host.querySelector("#entry-name") as HTMLInputElement, "  Gina ");
    await click(host.querySelector("button[type=submit]"));
    const call = calls(f).find((c) => c[0].endsWith("/join"))!;
    expect(call[0]).toBe("/api/shares/tok/join");
    expect(JSON.parse(call[1]!.body as string)).toEqual({ displayName: "Gina" });
    expect(assign).toHaveBeenCalledWith("/p/p1");
    expect(sessionStorage.getItem("typst-collab:share:p1")).toBe("tok");
    expect(localStorage.getItem("typst-collab:share:p1")).toBeNull();
  });
  it("an empty name lets the server choose one", async () => {
    const f = vi.fn((url: string) => (url.endsWith("/join") ? res(200, { ok: true, kind: "guest", projectId: "p1", role: "editor" }) : res(200, info()))); vi.stubGlobal("fetch", f);
    await entry(); await click(host.querySelector("button[type=submit]"));
    expect(JSON.parse(calls(f).find((c) => c[0].endsWith("/join"))![1]!.body as string)).toEqual({});
  });
  it("a link that wants an account sends the visitor to sign in and back, and offers registration only when it is open", async () => {
    vi.stubGlobal("fetch", vi.fn(() => res(200, info({ requireAccount: true }))));
    await entry();
    expect(host.querySelector("#entry-name")).toBeNull();
    expect((byText("a", /Sign in to continue/) as HTMLAnchorElement).getAttribute("href")).toBe("/login?next=%2Fs%2Ftok");
    expect(byText("a", /Create an account/)).toBeUndefined();
    useAuth.setState({ config: { ...useAuth.getState().config!, registration: "open" } });
    await entry();
    expect(byText("a", /Create an account/)).toBeDefined();
  });
  it("a signed-in visitor joins with the account, and may copy when the link allows it", async () => {
    const f = vi.fn((url: string) => (url.endsWith("/join") ? res(200, { ok: true, kind: "user", projectId: "p1", role: "editor" }) : url.endsWith("/clone") ? res(201, { id: "p2", name: "Thesis (copy)" }) : res(200, info({ signedIn: true, allowClone: true }))));
    vi.stubGlobal("fetch", f);
    await entry("/s/tok?copy=1");
    expect(byText("button", /Copy to my account/)).toBeDefined();
    await click(byText("button", /Copy to my account/));
    expect(calls(f).some((c) => c[0] === "/api/projects/p1/clone")).toBe(true);
    expect(host.textContent).toMatch(/project/); // routed to /p/p2
  });
  it.each([
    [404, "link_not_found", undefined, /doesn’t work/],
    [410, "link_gone", { reason: "revoked" }, /turned off/],
    [410, "link_gone", { reason: "expired" }, /expired/],
  ])("a dead link (%i %s) says so and offers no way in", async (status, code, details, re) => {
    vi.stubGlobal("fetch", vi.fn(() => res(status, { error: { code, message: "x", details } })));
    await entry();
    expect(host.textContent).toMatch(re);
    expect(host.querySelector("#entry-name")).toBeNull();
  });
  it("a public lookup never feeds the central auth handler (a 403 setup_required must not bounce a visitor to /setup)", async () => {
    vi.stubGlobal("fetch", vi.fn(() => res(403, { error: { code: "setup_required", message: "x" } })));
    await entry();
    expect(host.textContent).toMatch(/isn’t ready/);
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("the invite page", () => {
  const invite = (v: unknown) => { const f = vi.fn((url: string) => (url.includes("/register") ? res(201, { kind: "user", user: { id: "u9" }, joinedProject: { id: "p1", name: "Thesis", role: "editor" } }) : res(200, v))); vi.stubGlobal("fetch", f); return f; };
  const valid = { valid: true, kind: "user", inviterName: "Ada", project: { id: "p1", name: "Thesis" }, projectRole: "editor", note: "Welcome", expiresAt: Date.now() + 86_400_000 };

  it("says who invited you and what you will get", async () => {
    invite(valid); await render(<InvitePage token="tok" />);
    expect(host.textContent).toMatch(/Ada invited you/);
    expect(host.textContent).toMatch(/Thesis/);
    expect(host.textContent).toMatch(/as an editor/);
    expect(host.textContent).toMatch(/Welcome/);
  });
  it("registers lower-cased, then lands in the invited project with a full page load", async () => {
    const f = invite(valid); await render(<InvitePage token="tok" />);
    setValue(host.querySelector("#reg-user") as HTMLInputElement, "Nina.N"); setValue(host.querySelector("#reg-pass") as HTMLInputElement, "Garden-window-4821"); setValue(host.querySelector("#reg-again") as HTMLInputElement, "Garden-window-4821");
    await click(host.querySelector("button[type=submit]"));
    const call = calls(f).find((c) => c[0].includes("/register"))!;
    expect(call[0]).toBe("/api/invites/tok/register");
    expect(JSON.parse(call[1]!.body as string)).toEqual({ username: "nina.n", password: "Garden-window-4821" });
    expect(assign).toHaveBeenCalledWith("/p/p1");
  });
  it("refuses a bad username before calling the server", async () => {
    const f = invite(valid); await render(<InvitePage token="tok" />);
    setValue(host.querySelector("#reg-user") as HTMLInputElement, "ab"); await click(host.querySelector("button[type=submit]"));
    expect(host.querySelector(".authx__error")?.textContent).toMatch(/at least 3/);
    expect(f).toHaveBeenCalledTimes(1); // only the lookup
  });
  it.each([["used", /already used/], ["expired", /expired/], ["unknown", /doesn’t work/], ["closed", /closed/]])("an invalid invite (%s) has no form", async (reason, re) => {
    invite({ valid: false, reason }); await render(<InvitePage token="tok" />);
    expect(host.textContent).toMatch(re as RegExp);
    expect(host.querySelector("#reg-user")).toBeNull();
  });
});

describe("the profile editor", () => {
  it("offers presets only: every shared avatar and colour, no free colour, no upload", async () => {
    await render(<ProfileEditor name="Ada" icon="fox" color={IDENTITY_COLORS[0]!} onSave={async () => undefined} />);
    expect(host.querySelectorAll(".identity-pop__icon").length).toBe(AVATAR_ICONS.length);
    expect(host.querySelectorAll(".identity-pop__swatch").length).toBe(IDENTITY_COLORS.length);
    expect(host.querySelector("input[type=color], input[type=file]")).toBeNull();
    expect(host.querySelector("[aria-label=robot]")).toBeNull(); // the agent's icon is not selectable
  });
  it("saves each change on its own, with only the changed field", async () => {
    const save = vi.fn(async () => undefined);
    await render(<ProfileEditor name="Ada" icon="fox" color={IDENTITY_COLORS[0]!} onSave={save} />);
    await click(host.querySelectorAll(".identity-pop__swatch")[2]);
    expect(save).toHaveBeenLastCalledWith({ color: IDENTITY_COLORS[2] });
    const other = AVATAR_ICONS.find((i) => i !== "fox")!;
    await click(host.querySelector(`[aria-label=${other}]`));
    expect(save).toHaveBeenLastCalledWith({ icon: other });
    await click(host.querySelectorAll(".identity-pop__swatch")[0]); // already the current colour: nothing to save
    expect(save).toHaveBeenCalledTimes(2);
  });
});

describe("administrator settings", () => {
  const settings = { registration: "closed", usersCanInvite: false, guestEditLinks: true, guestExport: true, maxLinksPerProject: 20 };
  it("shows the live values, saves each change at once and refreshes the app-wide configuration", async () => {
    const f = vi.fn((url: string, init?: RequestInit) => (url === "/api/admin/settings" && init?.method === "PATCH" ? res(200, { ...settings, ...JSON.parse(init.body as string) }) : url === "/api/admin/settings" ? res(200, settings) : res(200, { ...useAuth.getState().config, registration: "invite" })));
    vi.stubGlobal("fetch", f);
    await render(<SettingsPanel />);
    expect((host.querySelector("input[name=registration]:checked") as HTMLInputElement).parentElement?.textContent).toMatch(/Closed/);
    await click([...host.querySelectorAll<HTMLInputElement>("input[name=registration]")][1]);
    const patch = calls(f).find((c) => c[1]?.method === "PATCH")!;
    expect(JSON.parse(patch[1]!.body as string)).toEqual({ registration: "invite" });
    await flush();
    expect(useAuth.getState().config?.registration).toBe("invite");
    expect(host.textContent).toMatch(/at most 20 active share links/);
  });
  it("“users can invite” waits for registration to be allowed, and a failed save puts the old value back", async () => {
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => (init?.method === "PATCH" ? res(500, { error: { code: "x", message: "nope" } }) : res(200, settings))));
    await render(<SettingsPanel />);
    const toggles = () => [...host.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(toggles()[0]!.disabled).toBe(true);
    await click(toggles()[2]); // guest export: the save fails
    expect(toggles()[2]!.checked).toBe(true);
  });
});

describe("the share dialog", () => {
  const links = [{ id: "l1", label: "Reviewers", role: "commenter", requireAccount: false, allowClone: false, createdAt: 1, expiresAt: null, maxUses: null, useCount: 2, lastUsedAt: null, revokedAt: null, status: "active", createdBy: { id: "u", displayName: "Ada" }, activeGuests: 1 }];
  const mount = async (f: ReturnType<typeof vi.fn>) => { vi.stubGlobal("fetch", f); await render(<ShareDialog open onClose={() => undefined} projectId="p1" projectName="Thesis" />); };
  const members = { owner: { id: "u", username: "ada", displayName: "Ada", icon: "fox", color: "#111" }, members: [] };

  it("lists links with their role, expiry and who is in through them, never with an address", async () => {
    await mount(vi.fn((url: string) => (url.endsWith("/members") ? res(200, members) : res(200, links))));
    await click(byText("button[role=tab]", /Links/));
    expect(host.textContent).toMatch(/Reviewers/);
    expect(host.textContent).toMatch(/Never expires/);
    expect(host.textContent).toMatch(/2 uses · 1 here now/);
    expect(host.textContent).toMatch(/shown only when you create it/);
    expect(host.querySelector(".share__created")).toBeNull();
  });
  it("creates a link with an explicit expiry, shows its address once, and does not keep it after Done", async () => {
    const created = { link: { ...links[0], id: "l2", label: "Handout", role: "viewer", expiresAt: null }, token: "SECRETTOKEN", url: "http://localhost/s/SECRETTOKEN" };
    const f = vi.fn((url: string, init?: RequestInit) => (url.endsWith("/members") ? res(200, members) : init?.method === "POST" ? res(201, created) : res(200, links)));
    await mount(f);
    await click(byText("button[role=tab]", /Links/));
    await click(byText("button", /New link/));
    setValue(host.querySelector("#sl-label") as HTMLInputElement, " Handout ");
    setValue(host.querySelector("#sl-exp") as HTMLSelectElement, "never");
    await click(byText("button", /Create link/));
    const post = calls(f).find((c) => c[1]?.method === "POST")!;
    expect(post[0]).toBe("/api/projects/p1/shares");
    expect(JSON.parse(post[1]!.body as string)).toEqual({ role: "viewer", expires: "never", label: "Handout", requireAccount: false, allowClone: false });
    expect((host.querySelector(".share__created .secret__val") as HTMLInputElement).value).toBe("http://localhost/s/SECRETTOKEN");
    await click(byText(".share__created button", /^Done$/));
    expect(host.querySelector(".share__created")).toBeNull();
    expect(host.innerHTML).not.toContain("SECRETTOKEN");
  });
  it("an editor link for anonymous guests is not offered once the administrator switched it off, until sign-in is required", async () => {
    useAuth.setState({ config: { ...useAuth.getState().config!, guestEditLinks: false } });
    await mount(vi.fn((url: string) => (url.endsWith("/members") ? res(200, members) : res(200, []))));
    await click(byText("button[role=tab]", /Links/)); await click(byText("button", /New link/));
    const editor = () => [...host.querySelectorAll<HTMLOptionElement>("#sl-role option")].find((o) => o.value === "editor")!;
    expect(editor().disabled).toBe(true);
    await click(host.querySelector(".share__checks input"));
    expect(editor().disabled).toBe(false);
  });
});

describe("a guest sees one project and nothing else", () => {
  const guest = { kind: "guest", project: { id: "p1", name: "Thesis" }, role: "commenter", linkId: "l1", name: "Gina", icon: "fox", color: "#111", authorId: "g:l1:Gina", sessionId: "s1", allowClone: false, setupRequired: false } as never;
  const at = (url: string) => render(<Routes><Route path="/" element={<Gate><p>home</p></Gate>} /><Route path="/p/:projectId" element={<Gate><p>workspace</p></Gate>} /></Routes>, url);
  beforeEach(() => useAuth.setState({ guest }));
  it("the project list sends a guest to their project (the list itself is closed to them)", async () => { await at("/"); expect(host.textContent).toBe("workspace"); });
  it("another project does too", async () => { await at("/p/other"); expect(host.textContent).toBe("workspace"); });
  it("their own project opens", async () => { await at("/p/p1"); expect(host.textContent).toBe("workspace"); });
  it("without a session and without a guest, the visitor is sent to sign in", async () => {
    useAuth.setState({ guest: null, me: null });
    await at("/p/p1");
    expect(host.textContent).toBe(""); // redirected to /login, which this route table does not have
  });
});

describe("the screen of a guest whose link ended", () => {
  it.each([["revoked", /turned off/], ["expired", /expired/], ["access-lost", /no longer have access/], ["unknown", /no longer works/]])("%s", async (reason, re) => {
    await render(<GuestEnded reason={reason as never} />);
    expect(host.textContent).toMatch(re as RegExp);
    expect(host.textContent).toMatch(/saved in the project/);
  });
});
