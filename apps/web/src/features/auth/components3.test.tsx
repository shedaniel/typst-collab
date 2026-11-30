// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAuthForTests, useAuth } from "~/lib/auth";
import { AdminTokensPanel } from "./AdminTokens";
import { TokensCard } from "./TokensCard";
import { SettingsPanel } from "./AdminSettings";
import { PruneDialog } from "~/features/versions/PruneDialog";
import { useAccess, FULL_ACCESS } from "./access";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ||= function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ||= function (this: HTMLDialogElement) { this.removeAttribute("open"); };

let host: HTMLDivElement; let root: Root;
type Call = [string, RequestInit | undefined];
const res = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)); }); };
const render = async (el: React.ReactElement) => { await act(async () => { root.render(<MemoryRouter>{el}</MemoryRouter>); }); await flush(); };
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click(); }); await flush(); };
const setValue = (el: HTMLInputElement, v: string) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v); act(() => { el.dispatchEvent(new Event("input", { bubbles: true })); }); };
const byText = (sel: string, re: RegExp) => [...document.querySelectorAll<HTMLElement>(sel)].find((e) => re.test(e.textContent ?? ""));
const calls = (f: ReturnType<typeof vi.fn>) => f.mock.calls as unknown as Call[];

const tok = (o: Record<string, unknown> = {}) => ({ id: "t1", label: "claude-code", scope: "write", projectId: null, projectName: null, createdAt: Date.now() - 86_400_000, expiresAt: null, lastUsedAt: Date.now() - 3_600_000, lastUsedIp: "10.0.0.7", revokedAt: null, status: "active", userId: "u1", username: "quinn", displayName: "Quinn", ...o });

beforeEach(() => {
  resetAuthForTests(); useAccess.setState({ projectId: "p1", ...FULL_ACCESS });
  useAuth.setState({ mode: "accounts", me: { user: { id: "u0", username: "admin", displayName: "Admin", role: "admin" } as never, mustChangePassword: false, setupRequired: false }, config: { mode: "accounts", registration: "closed", setupRequired: false, guestEditLinks: true, guestExport: true, usersCanInvite: false, showIps: "everyone", version: "1" } });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); resetAuthForTests(); });

describe("admin: every agent token", () => {
  it("lists owner, scope, project, last use with its address, and filters by owner", async () => {
    const f = vi.fn((url: string) => res(200, url.includes("user=") ? [tok({ id: "t9" })] : [tok(), tok({ id: "t2", label: "old", status: "revoked", revokedAt: 1, projectId: "p", projectName: "Thesis", scope: "read", lastUsedAt: null, lastUsedIp: null })]));
    vi.stubGlobal("fetch", f);
    await render(<AdminTokensPanel />);
    expect(host.querySelectorAll("tbody tr")).toHaveLength(2);
    const row = host.querySelector("tbody tr")!.textContent!;
    expect(row).toMatch(/claude-code/); expect(row).toMatch(/Quinn/); expect(row).toMatch(/@quinn/); expect(row).toMatch(/Read and write/); expect(row).toMatch(/10\.0\.0\.7/); expect(row).toMatch(/All projects/);
    expect(host.querySelectorAll("tbody tr")[1]!.textContent).toMatch(/Thesis.*Revoked|Read only/s);
    expect(host.textContent).toMatch(/1 active of 2/);
    setValue(host.querySelector("input[aria-label=Owner]") as HTMLInputElement, "quinn");
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); }); await flush();
    expect(calls(f).at(-1)![0]).toBe("/api/admin/tokens?user=quinn");
  });
  it("addresses are hidden when the server hides them", async () => {
    useAuth.setState({ config: { ...useAuth.getState().config!, showIps: "none" } });
    vi.stubGlobal("fetch", vi.fn(() => res(200, [tok()])));
    await render(<AdminTokensPanel />);
    expect(host.textContent).not.toMatch(/10\.0\.0\.7/);
  });
});

describe("renaming a token", () => {
  it("PATCHes the label and reloads; an invalid name is refused before the server", async () => {
    const f = vi.fn((_u: string, init?: RequestInit) => (init?.method === "PATCH" ? res(200, tok({ label: "cursor" })) : res(200, [tok()])));
    vi.stubGlobal("fetch", f);
    await render(<TokensCard />);
    await click(host.querySelector("button[aria-label='Rename claude-code']"));
    const input = host.querySelector("input[aria-label='Token name']") as HTMLInputElement;
    setValue(input, "   "); await click(byText("button", /^Save$/));
    expect(host.querySelector(".tok__rename .field__error")!.textContent).toMatch(/Give the token a name/);
    expect(calls(f).some((c) => c[1]?.method === "PATCH")).toBe(false);
    setValue(input, " cursor "); await click(byText("button", /^Save$/));
    const patch = calls(f).find((c) => c[1]?.method === "PATCH")!;
    expect(patch[0]).toBe("/api/account/tokens/t1"); expect(JSON.parse(patch[1]!.body as string)).toEqual({ label: "cursor" });
  });
});

describe("settings: server defaults and custom markers", () => {
  const base = { registration: "closed", usersCanInvite: false, guestEditLinks: true, guestExport: true, maxLinksPerProject: 20, defaultUserStorageMb: 2048, defaultUserMaxProjects: 0, maxProjectMb: 0, maxUploadMb: 100, maxFilesPerProject: 300, maxDocMb: 64, maxCompilesPerUser: 2, maxLspPerUser: 4, maxWsPerIp: 40 };
  const info = (o: Record<string, unknown> = {}, overridden: string[] = []) => ({ ...base, ...o, defaults: { ...base, defaultUserStorageMb: 1024, maxFilesPerProject: 500, registration: "closed" }, overridden });
  it("shows the server's default (not the documented one), marks overrides 'custom' and resets with one click", async () => {
    const f = vi.fn((_u: string, init?: RequestInit) => (init?.method === "PATCH" ? res(200, info({ ...JSON.parse(init.body as string) })) : res(200, info({}, ["defaultUserStorageMb", "maxFilesPerProject"]))));
    vi.stubGlobal("fetch", f);
    await render(<SettingsPanel />);
    const files = host.querySelector("#lim-maxFilesPerProject")!.closest(".lim__row")!;
    expect(files.textContent).toMatch(/custom/); expect(files.textContent).toMatch(/default 500/);
    expect(host.querySelector("#lim-maxUploadMb")!.closest(".lim__row")!.textContent).not.toMatch(/custom/);
    await click(host.querySelector("button[aria-label='Reset Files per project to its default']"));
    const patch = calls(f).find((c) => c[1]?.method === "PATCH")!;
    expect(JSON.parse(patch[1]!.body as string)).toEqual({ maxFilesPerProject: 500 });
  });
  it("every limit explains itself in a tooltip", async () => {
    vi.stubGlobal("fetch", vi.fn(() => res(200, info())));
    await render(<SettingsPanel />);
    const infos = [...host.querySelectorAll(".lim__info")];
    expect(infos).toHaveLength(9);
    expect(infos.every((i) => (i.getAttribute("aria-label") ?? "").length > 60)).toBe(true);
  });
});

describe("pruning versions", () => {
  it("shows a dry run for the chosen numbers, and only then offers the real thing", async () => {
    const f = vi.fn((_u: string, init?: RequestInit) => res(200, { removed: 7, kept: 20, skipped: 1, freedBytes: 0, blobsRemoved: 0, dryRun: JSON.parse(init!.body as string).dryRun === true }));
    vi.stubGlobal("fetch", f);
    await render(<PruneDialog open onClose={() => undefined} projectId="p1" onDone={() => undefined} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); }); await flush();
    const first = calls(f)[0]!;
    expect(first[0]).toBe("/api/projects/p1/versions/prune"); expect(JSON.parse(first[1]!.body as string)).toEqual({ keepLast: 20, olderThanDays: 30, dryRun: true });
    expect(host.textContent).toMatch(/7 versions would be removed; 20 kept, 1 protected/);
    expect((byText("button", /^Delete 7$/) as HTMLButtonElement).disabled).toBe(false);
    setValue(host.querySelector("#pr-keep") as HTMLInputElement, "5000");
    await flush(); expect(host.querySelector(".field__error")!.textContent).toMatch(/at most 1,000/);
    expect(calls(f).every((c) => JSON.parse(c[1]!.body as string).dryRun === true)).toBe(true); // nothing real was sent
  });
});
