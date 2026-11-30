// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAuthForTests, useAuth } from "~/lib/auth";
import { useAccess, FULL_ACCESS } from "./access";
import { HomePage } from "~/features/home/HomePage";
import { ShareDialog } from "./ShareDialog";
import { AdminViewBanner } from "./AdminViewBanner";
import { ProjectAdminChip } from "./WorkspaceAccess";
import { AboutDialog } from "~/features/about/AboutDialog";
import { ProjectsPanel } from "./AdminProjects";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ||= function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ||= function (this: HTMLDialogElement) { this.removeAttribute("open"); };

let host: HTMLDivElement; let root: Root;
type Call = [string, RequestInit | undefined];
const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)); }); };
const render = async (el: React.ReactElement, path = "/") => { await act(async () => { root.render(<MemoryRouter key={path} initialEntries={[path]}>{el}</MemoryRouter>); }); await flush(); };
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await flush(); };
const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
const byText = (sel: string, re: RegExp) => all(sel).find((e) => re.test(e.textContent ?? ""));
const calls = (f: ReturnType<typeof vi.fn>) => f.mock.calls as unknown as Call[];
const transfers = (f: ReturnType<typeof vi.fn>) => calls(f).filter((c) => /\/transfer$/.test(c[0]) && c[1]?.method === "POST").map((c) => ({ url: c[0], body: JSON.parse(String(c[1]!.body)) as Record<string, unknown> }));

const ME = { id: "me", username: "root", displayName: "Root", role: "admin" };
const signIn = (role: "admin" | "user") => useAuth.setState({ mode: "accounts", me: { user: { ...ME, role } as never, mustChangePassword: false, setupRequired: false }, config: { mode: "accounts", registration: "closed", setupRequired: false, guestEditLinks: true, guestExport: true, usersCanInvite: false, showIps: "everyone", version: "1" } });
const proj = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `Project ${id}`, createdAt: 1, updatedAt: Date.now() - Number(id.replace(/\D/g, "") || 0) * 1000, mainFile: "main.typ", fileCount: 2, ownerId: "def", ownerName: "admin", role: "owner", viaAdmin: true, ...extra });

beforeEach(() => {
  resetAuthForTests(); useAccess.setState({ projectId: "p1", ...FULL_ACCESS });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  try { sessionStorage.clear(); localStorage.clear(); } catch { /* none */ }
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); resetAuthForTests(); });

describe("home page: an administrator takes over projects", () => {
  const list = [proj("p1"), proj("p2"), proj("p3"), proj("p4", { ownerId: "me", ownerName: "Root", viaAdmin: false }), proj("p5", { ownerId: "ada", ownerName: "Ada" })];
  const api = () => vi.fn((url: string, init?: RequestInit) => {
    if (url.startsWith("/api/projects") && !init?.method) return json(200, list);
    if (/\/transfer$/.test(url)) return json(200, { ok: true });
    return json(200, {});
  });

  it("shows the subtitle of the open tab, with the upgrade note and owner filter on All projects", async () => {
    signIn("admin"); vi.stubGlobal("fetch", api());
    await render(<HomePage />, "/?tab=all");
    expect(host.querySelector(".home__sub")!.textContent).toBe("5 projects on this server, 1 owned by you");
    expect(host.querySelector(".home__note")!.textContent).toMatch(/After upgrading from the pre-accounts version all projects belong to the default admin: select them and transfer them to yourself\./);
    const sel = host.querySelector<HTMLSelectElement>("select[aria-label='Filter by owner']")!;
    expect([...sel.options].map((o) => o.textContent)).toEqual(["Any owner", "Owned by someone else", "Owned by Ada", "Owned by admin"]);
  });

  it("owner chips offer 'Take ownership', and the row menu both 'Take ownership' and 'Transfer…'", async () => {
    signIn("admin"); vi.stubGlobal("fetch", api());
    await render(<HomePage />, "/?tab=all");
    expect(all(".prow__take")).toHaveLength(4); // not on the project the administrator already owns
    expect(all(".prow__take").every((b) => /Take ownership/.test(b.textContent!))).toBe(true);
    await click(host.querySelector("button[aria-label='Actions for Project p1']"));
    const items = all("[role=menuitem]").map((m) => m.textContent);
    expect(items).toEqual(expect.arrayContaining(["Take ownership", "Transfer…"]));
  });

  it("bulk: tick three projects (Shift range), 'Take ownership of selected' sends one POST per project and reloads the list", async () => {
    signIn("admin"); const f = api(); vi.stubGlobal("fetch", f);
    await render(<HomePage />, "/?tab=all");
    const boxes = () => all(".prow__sel") as HTMLInputElement[];
    expect(boxes()).toHaveLength(5);
    await click(boxes()[0]);
    await act(async () => { boxes()[2]!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })); }); await flush();
    expect(host.querySelector(".home__bulk")!.textContent).toMatch(/3 selected/);
    await click(byText(".home__bulk button", /Take ownership of selected/));
    expect(host.querySelector("dialog[open]")!.textContent).toMatch(/Take ownership of 3 projects/);
    expect(host.querySelector("dialog[open]")!.textContent).toMatch(/storage is charged to your quota/i);
    expect(transfers(f)).toHaveLength(0); // nothing is sent before the confirmation
    await click(byText("dialog[open] button.btn--primary", /Take ownership/));
    const sent = transfers(f);
    expect(sent.map((s) => s.url)).toEqual(["/api/projects/p1/transfer", "/api/projects/p2/transfer", "/api/projects/p3/transfer"]);
    expect(sent.every((s) => JSON.stringify(s.body) === JSON.stringify({ userId: "me", keepAccess: true, keepAccessRole: "editor" }))).toBe(true);
    expect(calls(f).filter((c) => c[0] === "/api/projects" && !c[1]?.method).length).toBeGreaterThanOrEqual(2); // the list was read again
  });

  it("'Transfer selected to…' needs a person, and 'No access' sends keepAccess false", async () => {
    signIn("admin");
    const f = vi.fn((url: string, init?: RequestInit) => {
      if (url.startsWith("/api/users/lookup")) return json(200, [{ id: "ada", username: "ada", displayName: "Ada", icon: "A", color: "#3366aa" }]);
      if (/\/transfer$/.test(url)) return json(200, { ok: true });
      if (url.startsWith("/api/projects") && !init?.method) return json(200, list);
      return json(200, {});
    }); vi.stubGlobal("fetch", f);
    await render(<HomePage />, "/?tab=all");
    await click(host.querySelector(".prow__sel"));
    await click(byText(".home__bulk button", /Transfer selected to/));
    const go = byText("dialog[open] button.btn--primary", /Transfer/) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    const input = document.querySelector<HTMLInputElement>("dialog[open] input[role=combobox]")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "ad");
    await act(async () => { input.dispatchEvent(new Event("input", { bubbles: true })); await new Promise((r) => setTimeout(r, 300)); }); await flush();
    await click(document.querySelector("dialog[open] [role=option] button"));
    const keep = document.querySelector<HTMLSelectElement>("dialog[open] #tr-keep")!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(keep, "none");
    await act(async () => { keep.dispatchEvent(new Event("change", { bubbles: true })); }); await flush();
    await click(byText("dialog[open] button.btn--primary", /Transfer/));
    expect(transfers(f)).toEqual([{ url: "/api/projects/p1/transfer", body: { userId: "ada", keepAccess: false } }]);
  });

  it("Shift-click still extends the range when the list is filtered (the previous click is remembered)", async () => {
    signIn("admin"); vi.stubGlobal("fetch", api());
    await render(<HomePage />, "/?tab=all");
    const sel = host.querySelector<HTMLSelectElement>("select[aria-label='Filter by owner']")!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, "user:def");
    await act(async () => { sel.dispatchEvent(new Event("change", { bubbles: true })); }); await flush();
    const boxes = () => all(".prow__sel") as HTMLInputElement[];
    await click(boxes()[0]); await click(boxes()[1]); // two plain clicks in a row, so the ref has moved before the first updater runs
    await act(async () => { boxes()[2]!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })); }); await flush();
    expect(boxes().map((b) => b.checked)).toEqual([true, true, true]);
  });

  it("filters by owner", async () => {
    signIn("admin"); vi.stubGlobal("fetch", api());
    await render(<HomePage />, "/?tab=all");
    const sel = host.querySelector<HTMLSelectElement>("select[aria-label='Filter by owner']")!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, "not-me");
    await act(async () => { sel.dispatchEvent(new Event("change", { bubbles: true })); }); await flush();
    expect(all(".prow")).toHaveLength(4);
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, "user:ada");
    await act(async () => { sel.dispatchEvent(new Event("change", { bubbles: true })); }); await flush();
    expect(all(".prow__name").map((n) => n.textContent)).toEqual(["Project p5"]);
  });

  it("a regular user has no checkboxes, owner filter, take-ownership or upgrade note, and says 'owned by you'", async () => {
    signIn("user"); vi.stubGlobal("fetch", vi.fn(() => json(200, [proj("p9", { ownerId: "me", ownerName: "Root", viaAdmin: false })])));
    await render(<HomePage />);
    expect(host.querySelector(".prow__sel, .prow__take, .home__note, select[aria-label='Filter by owner']")).toBeNull();
    expect(host.querySelector(".home__sub")!.textContent).toBe("1 project, owned by you");
  });

  it("none mode keeps 'open to everyone on this network' and none of the new controls", async () => {
    vi.stubGlobal("fetch", vi.fn(() => json(200, [{ id: "a", name: "A", createdAt: 1, updatedAt: 1, mainFile: "main.typ", fileCount: 1 }, { id: "b", name: "B", createdAt: 1, updatedAt: 1, mainFile: "main.typ", fileCount: 1 }])));
    await render(<HomePage />);
    expect(host.querySelector(".home__sub")!.textContent).toBe("2 documents, open to everyone on this network");
    expect(host.querySelector(".prow__sel, .prow__take, .home__tabs")).toBeNull();
  });

  it("empty states per tab", async () => {
    signIn("user"); vi.stubGlobal("fetch", vi.fn(() => json(200, [])));
    await render(<HomePage />);
    expect(host.querySelector(".home__sub")!.textContent).toBe("No projects yet");
    expect(host.querySelector(".empty__text")!.textContent).not.toMatch(/network/);
    await render(<HomePage />, "/?tab=shared");
    expect(host.querySelector(".home__sub")!.textContent).toBe("Nothing has been shared with you yet");
    expect(host.querySelector(".home__none")!.textContent).toMatch(/^Nothing has been shared with you yet/);
  });
});

describe("admin projects table", () => {
  it("has bulk selection, a visible 'Take ownership' on rows not mine, and the upgrade note", async () => {
    signIn("admin");
    const rows = [["p1", "def", "admin"], ["p2", "def", "admin"], ["p3", "me", "Root"]].map(([id, ownerId, ownerName]) => ({ id, name: `Project ${id}`, ownerId, ownerName, createdAt: 1, updatedAt: Date.now(), fileCount: 1, assetBytes: 0, textBytes: 1, versionBytes: 0, totalBytes: 1, memberCount: 0, linkCount: 0 }));
    const f = vi.fn((url: string, init?: RequestInit) => {
      if (url.startsWith("/api/admin/users")) return json(200, [{ id: "def", username: "admin", displayName: "admin", role: "admin", disabled: false }]);
      if (url.startsWith("/api/admin/projects")) return json(200, { projects: rows, total: 3 });
      if (/\/transfer$/.test(url)) return json(200, { ok: true });
      return json(200, {});
    }); vi.stubGlobal("fetch", f);
    await render(<ProjectsPanel />);
    expect(host.querySelector(".home__note")!.textContent).toMatch(/select them and transfer them to yourself/);
    const take = all("tbody .btn--primary");
    expect(take.map((b) => b.textContent)).toEqual(["Take ownership", "Take ownership"]);
    await click(host.querySelector("thead input[type=checkbox]")); // select all on the page
    expect(host.querySelector(".home__bulk")!.textContent).toMatch(/3 selected/);
    expect(byText(".home__bulk button", /Take ownership of selected \(2\)/)).toBeTruthy(); // the one that is already mine is skipped
    await click(byText(".home__bulk button", /Take ownership of selected/));
    await click(byText("dialog[open] button.btn--primary", /Take ownership/));
    expect(transfers(f).map((t) => t.url)).toEqual(["/api/projects/p1/transfer", "/api/projects/p2/transfer"]);
  });
});

describe("workspace: the administrator banner", () => {
  const members = { owner: { id: "def", username: "admin", displayName: "admin", icon: "A", color: "#444" }, members: [], canManageMembers: true };
  it("names the owner, takes ownership in one confirmed step, and goes away once the project is theirs", async () => {
    signIn("admin"); useAccess.setState({ projectId: "p1", role: "owner", viaAdmin: true, canManage: true });
    const f = vi.fn((url: string, init?: RequestInit) => {
      if (/\/members$/.test(url)) return json(200, members);
      if (/\/transfer$/.test(url)) return json(200, { ok: true });
      if (/\/access$/.test(url)) return json(200, { role: "owner", canEdit: true, canComment: true, canManage: true, canDelete: true, canTransfer: true, canClone: true, viaAdmin: false });
      return json(200, {});
    }); vi.stubGlobal("fetch", f);
    const onShare = vi.fn();
    await render(<AdminViewBanner projectId="p1" projectName="Thesis" onShare={onShare} />);
    const b = host.querySelector("[data-banner=admin-view]")!;
    expect(b.textContent).toMatch(/You’re viewing as an administrator\./); expect(b.textContent).toMatch(/Owner: admin/);
    await click(byText("button", /Share…/)); expect(onShare).toHaveBeenCalled();
    await click(byText("button", /Take ownership/));
    expect(transfers(f)).toHaveLength(0);
    await click(byText("dialog[open] button.btn--primary", /Take ownership/));
    expect(transfers(f)).toEqual([{ url: "/api/projects/p1/transfer", body: { userId: "me", keepAccess: true, keepAccessRole: "editor" } }]);
    expect(useAccess.getState().viaAdmin).toBe(false); // the rights were read again
    expect(host.querySelector("[data-banner=admin-view]")).toBeNull();
  });
  it("can be dismissed, and is not shown to owners, other roles or in none mode", async () => {
    signIn("admin"); useAccess.setState({ projectId: "p1", role: "owner", viaAdmin: true });
    vi.stubGlobal("fetch", vi.fn(() => json(200, members)));
    await render(<AdminViewBanner projectId="p1" projectName="Thesis" onShare={() => {}} />);
    await click(host.querySelector("button[aria-label=Dismiss]"));
    expect(host.querySelector("[data-banner]")).toBeNull();
    useAccess.setState({ viaAdmin: false });
    await render(<AdminViewBanner projectId="p2" projectName="Mine" onShare={() => {}} />);
    expect(host.querySelector("[data-banner]")).toBeNull();
    resetAuthForTests(); useAccess.setState({ viaAdmin: true });
    await render(<AdminViewBanner projectId="p3" projectName="None" onShare={() => {}} />);
    expect(host.querySelector("[data-banner]")).toBeNull();
  });
});

describe("Share dialog, People tab, by the viewer's role", () => {
  const ref = (id: string, name: string) => ({ id, username: name.toLowerCase(), displayName: name, icon: name[0], color: "#336699" });
  const members = (canManageMembers: boolean) => ({ owner: ref("own", "Olga"), canManageMembers, members: [
    { ...ref("m1", "Mia"), role: "manager", allowClone: false, addedBy: null, createdAt: 1, canChange: false, canRemove: false },
    { ...ref("m2", "Ed"), role: "editor", allowClone: false, addedBy: null, createdAt: 1, canChange: true, canRemove: true },
  ] });
  const open = async (who: { id: string; role: "admin" | "user" }, m: ReturnType<typeof members>) => {
    useAuth.setState({ mode: "accounts", me: { user: { ...ME, ...who } as never, mustChangePassword: false, setupRequired: false }, config: null });
    vi.stubGlobal("fetch", vi.fn((url: string) => (/\/members$/.test(url) ? json(200, m) : /\/usage$/.test(url) ? json(403, { error: "forbidden" }) : json(200, {}))));
    await render(<ShareDialog open onClose={() => {}} projectId="p1" projectName="Thesis" />);
  };
  const roleOptions = () => [...document.querySelectorAll<HTMLOptionElement>("#sh-role option")].map((o) => o.textContent);

  it("the owner sees Ownership with 'Transfer ownership…' and may add an Admin", async () => {
    await open({ id: "own", role: "user" }, members(true));
    const sec = host.querySelector(".own")!;
    expect(sec.textContent).toMatch(/Olga \(you\)/); expect(byText(".own button", /Transfer ownership/)).toBeTruthy(); expect(byText(".own button", /Make me the owner/)).toBeUndefined();
    expect(roleOptions()).toEqual(["Viewer", "Commenter", "Editor", "Admin"]);
  });
  it("a site administrator also gets 'Make me the owner'", async () => {
    await open({ id: "me", role: "admin" }, members(true));
    expect(byText(".own button", /Make me the owner/)).toBeTruthy(); expect(byText(".own button", /Transfer ownership/)).toBeTruthy();
    expect(host.querySelector(".own")!.textContent).toMatch(/Make yourself the owner to have it under My projects/);
  });
  it("a project admin manages sharing but has no transfer button, cannot touch another admin, and says so", async () => {
    await open({ id: "m1", role: "user" }, members(true));
    expect(host.querySelector(".own")).toBeTruthy();
    expect(byText(".own button", /Transfer ownership|Make me the owner/)).toBeUndefined();
    expect(host.querySelector(".own")!.textContent).toMatch(/only the owner \(or a site administrator\) can transfer or delete/);
    expect(roleOptions()).toEqual(["Viewer", "Commenter", "Editor", "Admin"]);
    expect(host.querySelector("[aria-label='Role of Mia']")).toBeNull(); // a chip, not a select (canChange false)
    expect(host.querySelector(".share__row .rolechip--manager")!.textContent).toBe("Admin");
    expect(host.querySelector("[aria-label='Remove Mia']")).toBeNull();
    expect(host.querySelector("[aria-label='Role of Ed']")).toBeTruthy(); expect(host.querySelector("[aria-label='Remove Ed']")).toBeTruthy();
  });
  it("the add form is hidden for somebody who cannot manage members", async () => {
    await open({ id: "m2", role: "user" }, members(false));
    expect((host.querySelector(".share__add") as HTMLElement).hidden).toBe(true);
  });
  it("share links offer View, Comment and Edit, never Admin", async () => {
    await open({ id: "own", role: "user" }, members(true));
    await click(byText("[role=tab]", /Links/));
    await click(byText("button", /New link/));
    expect([...document.querySelectorAll<HTMLOptionElement>("#sl-role option")].map((o) => o.textContent)).toEqual(["View", "Comment", "Edit"]);
  });
});

describe("header chip for a project admin", () => {
  it("reads 'Admin' for a manager, nothing for editors or site administrators", async () => {
    signIn("user"); useAccess.setState({ role: "manager" });
    await render(<ProjectAdminChip />);
    expect(host.querySelector(".rolechip--manager")!.textContent).toBe("Admin");
    useAccess.setState({ role: "editor" }); await render(<ProjectAdminChip />);
    expect(host.innerHTML).toBe("");
    useAccess.setState({ role: "manager", viaAdmin: true }); await render(<ProjectAdminChip />);
    expect(host.innerHTML).toBe("");
  });
});

describe("About dialog wording in both modes", () => {
  const cfg = () => vi.stubGlobal("fetch", vi.fn(() => json(200, { version: "1", typstVersion: "0.13" })));
  it("accounts mode: roles, no 'no accounts'", async () => {
    signIn("user"); cfg();
    await render(<AboutDialog open onClose={() => {}} />);
    const t = document.querySelector("dialog")!.textContent!;
    expect(t).toMatch(/Accounts, roles and share links, or switch them off for a private network\./); expect(t).toMatch(/accounts and roles · no outside calls/);
    expect(t).not.toMatch(/no accounts/i); expect(t).toMatch(/an admin \(manages sharing\)/);
  });
  it("none mode: accounts are off", async () => {
    cfg();
    await render(<AboutDialog open onClose={() => {}} />);
    const t = document.querySelector("dialog")!.textContent!;
    expect(t).toMatch(/no accounts · no outside calls/); expect(t).toMatch(/Accounts are off here/); expect(t).not.toMatch(/Share links/);
  });
});
