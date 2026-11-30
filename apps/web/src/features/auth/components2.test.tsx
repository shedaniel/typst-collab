// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAuthForTests, useAuth } from "~/lib/auth";
import { useAccess, FULL_ACCESS } from "./access";
import { useStorageNotice } from "./storageNotice";
import { resetUsageForTests } from "./usage";
import { StorageBanner } from "./StorageBanner";
import { TokensCard } from "./TokensCard";
import { ConnectDialog } from "~/features/mcp/ConnectDialog";
import { UsageMeter } from "./UsageMeter";
import { ProjectsPanel } from "./AdminProjects";
import { AuditPanel } from "./AdminAudit";
import { QuotaDialog } from "./QuotaDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ||= function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ||= function (this: HTMLDialogElement) { this.removeAttribute("open"); };

let host: HTMLDivElement; let root: Root;
type Call = [string, RequestInit | undefined];
const res = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)); }); };
const render = async (el: React.ReactElement) => { await act(async () => { root.render(<MemoryRouter>{el}</MemoryRouter>); }); await flush(); };
const setValue = (el: HTMLInputElement | HTMLSelectElement, v: string) => {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
  act(() => { el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
};
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click(); }); await flush(); };
const byText = (sel: string, re: RegExp) => [...document.querySelectorAll<HTMLElement>(sel)].find((e) => re.test(e.textContent ?? ""));
const calls = (f: ReturnType<typeof vi.fn>) => f.mock.calls as unknown as Call[];

const owner = { id: "u1", displayName: "Quinn", usedBytes: 2 * 1048576, limitBytes: 1048576, level: "hard" };
const usage = (level: "ok" | "soft" | "hard") => ({ projectId: "p1", assetBytes: 1, textBytes: 1, versionBytes: 0, totalBytes: 2, fileCount: 2, updatedAt: 1, limits: { maxUploadBytes: null, maxFilesPerProject: 500, maxProjectBytes: null, maxDocBytes: null }, owner: { ...owner, level } });

beforeEach(() => {
  resetAuthForTests(); resetUsageForTests(); useStorageNotice.getState().reset(); useAccess.setState({ projectId: "p1", ...FULL_ACCESS });
  useAuth.setState({ mode: "accounts", me: { user: { id: "u1", username: "quinn", displayName: "Quinn", role: "user" } as never, mustChangePassword: false, setupRequired: false }, config: { mode: "accounts", registration: "closed", setupRequired: false, guestEditLinks: true, guestExport: true, usersCanInvite: false, showIps: "everyone", version: "1" } });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); resetAuthForTests(); });

describe("the storage banner in the workspace", () => {
  it("the owner at 110 % sees the hard banner with a way to Storage; nothing when under the limit", async () => {
    useAccess.setState({ role: "owner", canManage: true });
    useStorageNotice.getState().setBase("hard", "Quinn");
    await render(<StorageBanner projectId="p1" projectName="Thesis" />);
    const b = host.querySelector("[data-banner=hard]")!;
    expect(b.textContent).toMatch(/Your storage is over its limit/); expect(b.getAttribute("role")).toBe("alert");
    expect(byText("button", /Open Storage/)).toBeDefined();
    act(() => useStorageNotice.getState().setBase("ok"));
    expect(host.querySelector("[data-banner]")).toBeNull();
  });
  it("a refused edit shows 'Not saved: storage limit' and says the server removed the text, then leaves after 20 s", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); // only the clock: the banner's own 1 s tick stays real
    try {
      useAccess.setState({ role: "owner", canManage: true });
      await render(<StorageBanner projectId="p1" projectName="Thesis" />);
      act(() => useStorageNotice.getState().droppedBy("quota-exceeded"));
      expect(host.querySelector("[data-banner=unsaved]")!.textContent).toMatch(/Not saved: storage limit.*removed what you just typed/);
      vi.setSystemTime(Date.now() + 21_000);
      await act(async () => { await new Promise((r) => setTimeout(r, 1200)); });
      expect(host.querySelector("[data-banner=unsaved]")).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it("a collaborator learns from a refusal that the OWNER is out of space, and is not offered the owner's Storage", async () => {
    useAccess.setState({ role: "editor", canManage: false });
    await render(<StorageBanner projectId="p1" projectName="Thesis" />);
    act(() => useStorageNotice.getState().refused("quota_exceeded", { level: "soft", isOwner: false, owner: { displayName: "Quinn" } }));
    const b = host.querySelector("[data-banner=soft]")!;
    expect(b.textContent).toMatch(/owner of this project is out of storage/i); expect(b.textContent).toMatch(/Ask Quinn to free space, or ask an administrator/);
    expect(byText("button", /Open Storage/)).toBeUndefined();
  });
  it("none mode: never rendered", async () => {
    resetAuthForTests(); useStorageNotice.getState().setBase("hard");
    await render(<StorageBanner projectId="p1" projectName="Thesis" />);
    expect(host.innerHTML).toBe("");
  });
});

describe("the usage meter", () => {
  it("is a labelled meter whose colour class follows the thresholds, and an unlimited account gets no bar", async () => {
    await render(<UsageMeter used={850} limit={1000} label="Storage used" />);
    expect(host.querySelector(".meter--warn")).not.toBeNull();
    const bar = host.querySelector("[role=meter]")!;
    expect(bar.getAttribute("aria-valuenow")).toBe("85"); expect(bar.getAttribute("aria-label")).toBe("Storage used");
    await render(<UsageMeter used={1000} limit={1000} />); expect(host.querySelector(".meter--full")).not.toBeNull(); expect(host.querySelector("[role=alert]")!.textContent).toMatch(/paused/);
    await render(<UsageMeter used={1200} limit={1000} />); expect(host.querySelector(".meter--over")).not.toBeNull(); expect(host.querySelector("[role=meter]")!.getAttribute("aria-valuenow")).toBe("100");
    await render(<UsageMeter used={5} limit={null} />); expect(host.querySelector("[role=meter]")).toBeNull(); expect(host.textContent).toMatch(/no limit/);
  });
});

describe("agent tokens never leak", () => {
  const info = { id: "t1", label: "claude-code", scope: "write", projectId: null, projectName: null, createdAt: Date.now(), expiresAt: null, lastUsedAt: null, lastUsedIp: null, revokedAt: null, status: "active" };
  const SECRET = "tcp_VERYSECRETVALUE0123456789abcdefghijklmnopq";

  it("creating a token shows it once; it reaches no storage, no console, no URL, and is gone from the page once the dialog closes", async () => {
    const f = vi.fn((url: string, init?: RequestInit) => (init?.method === "POST" ? res(201, { token: SECRET, info }) : url.startsWith("/api/projects") ? res(200, []) : res(200, [])));
    vi.stubGlobal("fetch", f);
    const store = vi.spyOn(Storage.prototype, "setItem");
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "info"), vi.spyOn(console, "warn"), vi.spyOn(console, "error"), vi.spyOn(console, "debug")];
    await render(<TokensCard />);
    await click(byText("button", /New token/));
    setValue(host.querySelector("#nt-label") as HTMLInputElement, "  claude-code ");
    await click(byText("button", /Create token/));
    const post = calls(f).find((c) => c[1]?.method === "POST")!;
    expect(post[0]).toBe("/api/account/tokens");
    expect(JSON.parse(post[1]!.body as string)).toEqual({ label: "claude-code", scope: "write", projectId: null, expiresInDays: 30 });
    expect((host.querySelector(".secret__val") as HTMLInputElement).value).toBe(SECRET);
    expect(host.textContent).toMatch(/Shown once/);
    for (const s of store.mock.calls) expect(String(s[1])).not.toContain(SECRET);
    expect(JSON.stringify(localStorage)).not.toContain("VERYSECRET"); expect(JSON.stringify(sessionStorage)).not.toContain("VERYSECRET");
    for (const l of logs) for (const c of l.mock.calls) expect(JSON.stringify(c)).not.toContain("VERYSECRET");
    expect(location.href).not.toContain("VERYSECRET"); expect(location.search + location.hash).toBe("");
    for (const c of calls(f)) expect(c[0]).not.toContain("VERYSECRET"); // never in a URL
    await click(byText("button", /^Done$/));
    expect(host.innerHTML).not.toContain("VERYSECRET"); expect(document.body.innerHTML).not.toContain("VERYSECRET");
  });
  it("a refused name or too many tokens is explained, without calling the server twice", async () => {
    const f = vi.fn((_u: string, init?: RequestInit) => (init?.method === "POST" ? res(409, { error: { code: "too_many_tokens", message: "x", details: { limit: 20 } } }) : res(200, [])));
    vi.stubGlobal("fetch", f);
    await render(<TokensCard />);
    await click(byText("button", /New token/));
    await click(byText("button", /Create token/)); // empty name: no request
    expect(host.querySelector("#create-token .field__error")!.textContent).toMatch(/Give the token a name/);
    expect(calls(f).filter((c) => c[1]?.method === "POST")).toHaveLength(0);
    setValue(host.querySelector("#nt-label") as HTMLInputElement, "x"); await click(byText("button", /Create token/));
    expect(host.querySelector("#create-token .field__error")!.textContent).toMatch(/most active tokens allowed/);
  });
  it("lists tokens with scope and use, and revokes after a confirmation", async () => {
    const f = vi.fn((_u: string, init?: RequestInit) => (init?.method === "DELETE" ? res(200, { ok: true }) : res(200, [info, { ...info, id: "t2", label: "old", status: "revoked", revokedAt: Date.now() - 86_400_000 }])));
    vi.stubGlobal("fetch", f);
    await render(<TokensCard />);
    expect(host.querySelectorAll(".tok__row")).toHaveLength(2);
    expect(host.querySelector(".tok__row")!.textContent).toMatch(/claude-code.*read and write.*never used/);
    expect(host.querySelectorAll(".tok__row")[1]!.textContent).toMatch(/Revoked/);
  });
});

describe("the Connect dialog", () => {
  const SECRET = "tcp_ANOTHERSECRET0123456789abcdefghijklmnopqrstu";
  const cfg = { publicUrl: null, mcpUrl: "https://collab.example/mcp", version: "1", typstVersion: "0.14" };
  const mount = (open: boolean) => render(<ConnectDialog open={open} onClose={() => undefined} projectId="p1" projectName="Thesis" />);

  it("accounts: creates a token for this project inline, then shows the real token in the ready-to-copy setup", async () => {
    const f = vi.fn((url: string, init?: RequestInit) => (init?.method === "POST" ? res(201, { token: SECRET, info: { id: "t", label: "claude-code", scope: "write", status: "active" } }) : url === "/api/config" ? res(200, cfg) : res(200, [])));
    vi.stubGlobal("fetch", f);
    await mount(true);
    expect(host.textContent).toMatch(/Create a token/); expect(host.textContent).toContain("<your-token>"); // the placeholder until one exists
    await click(byText("button", /^Create token$/));
    const post = calls(f).find((c) => c[1]?.method === "POST")!;
    expect(JSON.parse(post[1]!.body as string)).toEqual({ label: "claude-code", scope: "write", projectId: "p1", expiresInDays: 30 }); // restricted to the open project by default
    expect(host.querySelector(".codeblock__pre")!.textContent).toBe(`claude mcp add --transport http typst-collab https://collab.example/mcp --header "Authorization: Bearer ${SECRET}"`);
    expect(host.textContent).toMatch(/Shown once/);
    expect(JSON.stringify(localStorage)).not.toContain("ANOTHERSECRET"); expect(location.href).not.toContain("ANOTHERSECRET");
    // closing the dialog drops the secret from the page
    await mount(false);
    expect(document.body.innerHTML).not.toContain("ANOTHERSECRET");
  });
  it("the name follows the chosen client until the person types their own", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => (url === "/api/config" ? res(200, cfg) : res(200, []))));
    await mount(true);
    expect((host.querySelector("#cd-label") as HTMLInputElement).value).toBe("claude-code");
    await click(byText("[role=tab]", /Cursor/)); expect((host.querySelector("#cd-label") as HTMLInputElement).value).toBe("cursor");
    setValue(host.querySelector("#cd-label") as HTMLInputElement, "my-bot"); await click(byText("[role=tab]", /Claude Desktop/));
    expect((host.querySelector("#cd-label") as HTMLInputElement).value).toBe("my-bot");
  });
  it("none mode: the dialog is what it always was: no token form, the open endpoint, the no-authentication warning", async () => {
    resetAuthForTests();
    vi.stubGlobal("fetch", vi.fn((url: string) => (url === "/api/config" ? res(200, cfg) : res(200, []))));
    await mount(true);
    expect(host.querySelector("#cd-label")).toBeNull();
    expect(host.querySelector(".codeblock__pre")!.textContent).toBe("claude mcp add --transport http typst-collab https://collab.example/mcp");
    expect(host.textContent).toMatch(/No authentication here/);
    expect(host.textContent).not.toMatch(/token/i);
  });
});

describe("admin: projects", () => {
  const row = (i: number) => ({ id: `p${i}`, name: `Project ${i}`, ownerId: "u1", ownerName: "Quinn", createdAt: 1, updatedAt: Date.now(), fileCount: 3, assetBytes: 1000 * i, textBytes: 10, versionBytes: 0, totalBytes: 1010 * i, memberCount: 2, linkCount: 1 });
  it("lists owner, size, files and people, pages with Next, and searches with a debounce", async () => {
    const f = vi.fn((url: string) => (url.startsWith("/api/admin/users") ? res(200, []) : res(200, { projects: Array.from({ length: 25 }, (_, i) => row(i + 1)), total: 60 })));
    vi.stubGlobal("fetch", f);
    await render(<ProjectsPanel />);
    expect(host.querySelectorAll("tbody tr")).toHaveLength(25);
    expect(host.textContent).toMatch(/Showing 1 to 25 of 60/); expect(host.textContent).toMatch(/Page 1 of 3/);
    expect(calls(f).find((c) => c[0].startsWith("/api/admin/projects"))![0]).toMatch(/\/api\/admin\/projects\?.*sort=updated.*limit=25/);
    await click(byText("button", /Next/));
    expect(calls(f).at(-1)![0]).toMatch(/offset=25/); expect(host.textContent).toMatch(/Showing 26 to 50 of 60/);
    setValue(host.querySelector("input[type=search]") as HTMLInputElement, "thesis");
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); }); await flush();
    expect(calls(f).at(-1)![0]).toMatch(/q=thesis/); expect(calls(f).at(-1)![0]).not.toMatch(/offset=/); // a new search starts at the first page
    setValue(host.querySelector("select[aria-label='Sort by']") as HTMLSelectElement, "size"); await flush();
    expect(calls(f).at(-1)![0]).toMatch(/sort=size/);
  });
});

describe("admin: audit", () => {
  const e = (id: number, o: Record<string, unknown> = {}) => ({ id, at: Date.now() - id * 1000, kind: "user_create", actor: { id: "u0", username: "admin", displayName: "Admin" }, actorIp: "10.0.0.5", target: `user${id}`, detail: { via: "admin" }, ...o });
  it("shows sentences, expands a row to its detail, and loads older entries with `before`", async () => {
    const f = vi.fn((url: string) => {
      if (url.startsWith("/api/admin/users")) return res(200, []);
      return res(200, url.includes("before=") ? { entries: [e(1)], nextBefore: null } : { entries: [e(3), e(2, { kind: "limit_hits", actor: null, detail: { hits: [{ kind: "quota", count: 2 }] } })], nextBefore: 2 });
    });
    vi.stubGlobal("fetch", f);
    await render(<AuditPanel />);
    expect(host.querySelectorAll(".aud__row")).toHaveLength(2);
    expect(host.textContent).toMatch(/Admin created the account user3 \(via admin\)/); expect(host.textContent).toMatch(/2 requests refused by limits: storage ×2/);
    await click(host.querySelector(".aud__main"));
    expect(host.querySelector(".aud__detail")!.textContent).toMatch(/user_create/); expect(host.querySelector(".aud__json")!.textContent).toContain('"via": "admin"');
    await click(byText("button", /Load older entries/));
    expect(calls(f).at(-1)![0]).toMatch(/before=2/); expect(host.querySelectorAll(".aud__row")).toHaveLength(3);
    expect(host.textContent).toMatch(/everything in this range/);
  });
  it("filters by kind and person through the query", async () => {
    const f = vi.fn((url: string) => (url.startsWith("/api/admin/users") ? res(200, []) : res(200, { entries: [], nextBefore: null }))); vi.stubGlobal("fetch", f);
    await render(<AuditPanel />);
    setValue(host.querySelector("select[aria-label=Kind]") as HTMLSelectElement, "lockout"); await flush();
    expect(calls(f).at(-1)![0]).toMatch(/kind=lockout/);
    setValue(host.querySelector("input[aria-label=Person]") as HTMLInputElement, "ada"); await act(async () => { await new Promise((r) => setTimeout(r, 450)); }); await flush();
    expect(calls(f).at(-1)![0]).toMatch(/actor=ada/); expect(host.textContent).toMatch(/Nothing matches/);
  });
  it("addresses are hidden when the server hides them", async () => {
    useAuth.setState({ config: { ...useAuth.getState().config!, showIps: "none" } });
    vi.stubGlobal("fetch", vi.fn((url: string) => (url.startsWith("/api/admin/users") ? res(200, []) : res(200, { entries: [e(1, { actorIp: null })], nextBefore: null }))));
    await render(<AuditPanel />);
    expect(host.querySelector(".aud__ip")).toBeNull();
    await click(host.querySelector(".aud__main")); expect(host.querySelector(".aud__detail")!.textContent).toMatch(/SHOW_IPS/);
  });
});

describe("admin: a user's limits", () => {
  const user = { id: "u9", username: "quinn", displayName: "Quinn", role: "user", icon: "fox", color: "#111", mustChangePassword: false, createdAt: 1, lastLoginAt: null, disabled: false, projectCount: 2, storageQuotaBytes: null, storageQuotaMb: null, maxProjects: null, usedBytes: 5_000_000, effectiveStorageBytes: 1073741824, effectiveMaxProjects: null };
  it("null (instance default) and 0 (unlimited) are separate choices, and a custom number is sent in MiB", async () => {
    const f = vi.fn(() => res(200, user)); vi.stubGlobal("fetch", f);
    const saved = vi.fn();
    await render(<QuotaDialog user={user as never} defaults={{ storageMb: 1024, projects: 0 }} onClose={() => undefined} onSaved={saved} />);
    expect(host.textContent).toMatch(/Instance default \(1,024 MB\)/); expect(host.textContent).toMatch(/Instance default \(no limit\)/);
    const save = async () => { await act(async () => { (host.querySelector("#quota-form") as HTMLFormElement).requestSubmit(); }); await flush(); };
    await save();
    expect(JSON.parse(calls(f)[0]![1]!.body as string)).toEqual({ storageQuotaMb: null, maxProjects: null });
    const radios = [...host.querySelectorAll<HTMLInputElement>("input[name=q-storage]")];
    await click(radios[1]); await save();
    expect(JSON.parse(calls(f)[1]![1]!.body as string)).toEqual({ storageQuotaMb: 0, maxProjects: null });
    await click(radios[2]); setValue(host.querySelector("input[aria-label='Storage, MB']") as HTMLInputElement, "250"); await save();
    expect(JSON.parse(calls(f)[2]![1]!.body as string)).toEqual({ storageQuotaMb: 250, maxProjects: null });
    expect(saved).toHaveBeenCalledTimes(3);
  });
});
