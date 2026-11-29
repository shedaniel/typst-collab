import { test, expect, uniq } from "../../support/fixtures.ts";

test.describe("admin screens", () => {
  test("users, invites, projects, settings and audit render for an admin", { tag: "@smoke" }, async ({ openContext, admin, newUser, newProject, shot }) => {
    const u = await newUser({ displayName: "Visible User" });
    const p = await newProject(u, { name: uniq("admin-view") });
    const page = await (await openContext(admin)).newPage();

    await page.goto("/admin/users");
    const nav = page.getByRole("navigation", { name: "Administration" });
    await expect(page.getByRole("heading", { name: "Users", level: 1 })).toBeVisible();
    await page.getByRole("searchbox", { name: "Search users" }).fill(u.username);
    await expect(page.getByRole("row", { name: new RegExp(u.username) })).toBeVisible();

    await nav.getByRole("link", { name: "Projects", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
    await page.getByRole("searchbox", { name: "Search projects" }).fill(p.name);
    await expect(page.getByText(p.name)).toBeVisible();
    await expect(page.getByRole("link", { name: `Open ${p.name}` })).toBeVisible();

    await nav.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
    await expect(page.getByRole("radiogroup")).toBeVisible();

    await nav.getByRole("link", { name: "Invites", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Invites", level: 1 })).toBeVisible();

    await nav.getByRole("link", { name: "Audit log", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Audit log", level: 1 })).toBeVisible();
    await shot(page, "admin-audit");
    const entries = page.getByRole("list", { name: "Audit entries" });
    await expect(entries.getByRole("listitem").first()).toBeVisible();
    await page.getByRole("searchbox", { name: "Person" }).fill(u.username);
  });

  test("the audit log records what happened (user creation, project creation, share changes)", async ({ admin, newUser, newProject }) => {
    const u = await newUser();
    const p = await newProject(u, { name: uniq("audited") });
    const link = await u.api.post(`/api/projects/${p.id}/shares`, { role: "viewer", expires: "1d" });
    await u.api.patch(`/api/projects/${p.id}/shares/${link.body.link.id}`, { revoked: true });
    const kinds = async () => (await admin.get("/api/admin/audit?limit=200")).body.entries.map((e: { kind: string }) => e.kind);
    await expect.poll(kinds).toEqual(expect.arrayContaining(["user_create", "login_ok", "share_create", "share_revoke"]));
    const filtered = await admin.get("/api/admin/audit?kind=share_create&limit=50");
    expect(filtered.body.entries.length).toBeGreaterThan(0);
    expect(filtered.body.entries.every((e: { kind: string }) => e.kind === "share_create")).toBe(true);
    // passwords and tokens never reach the log
    const all = JSON.stringify((await admin.get("/api/admin/audit?limit=500")).body);
    expect(all).not.toContain(u.password);
    expect(all).not.toMatch(/tcp_[A-Za-z0-9_-]{20,}/);
  });

  test("admin can open and see every project; a regular user cannot reach the admin API", async ({ admin, newUser, newProject, page, loginAs }) => {
    const u = await newUser();
    const p = await newProject(u, { name: uniq("admin-open") });
    await loginAs(page, admin);
    await page.goto("/?tab=all");
    await expect(page.getByRole("link", { name: new RegExp(p.name) })).toBeVisible();
    for (const path of ["/api/admin/users", "/api/admin/projects", "/api/admin/audit", "/api/admin/settings", "/api/admin/tokens"]) {
      expect((await u.api.get(path)).status, path).toBe(403);
    }
  });
});
