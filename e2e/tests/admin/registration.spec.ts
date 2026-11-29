import { test, expect, createShare, uniq } from "../../support/fixtures.ts";
import { Api } from "../../support/api.ts";
import { USER_PASSWORD } from "../../support/env.ts";
import { expectHome } from "../../support/ui.ts";

// Registration mode is instance-wide: this file owns the `admin` server's setting and walks closed -> open -> invite in order.
test.describe.configure({ mode: "serial" });

test.describe("registration modes and invites", () => {
  // a retry restarts the serial group from its first test: make sure it starts from the default again
  test.beforeAll(async ({ admin }) => {
    expect((await admin.patch("/api/admin/settings", { registration: "closed", guestEditLinks: true })).status).toBe(200);
  });

  test("closed (default): the register page says so and the API refuses", { tag: "@smoke" }, async ({ page, server }) => {
    await page.goto("/register");
    await expect(page.getByRole("heading", { name: "Registration is closed" })).toBeVisible();
    const anon = await Api.create(server.url);
    const r = await anon.post("/api/auth/register", { username: uniq("nope"), password: USER_PASSWORD });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe("registration_closed");
    await anon.dispose();
  });

  test("the admin switches registration to Open in Settings; anyone can then register", { tag: "@smoke" }, async ({ openContext, admin }) => {
    const ctx = await openContext(admin);
    const settings = await ctx.newPage();
    await settings.goto("/admin/settings");
    await expect(settings.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
    await settings.getByRole("radio", { name: /^Open/ }).check();
    await expect.poll(async () => (await admin.get("/api/admin/settings")).body.registration).toBe("open");

    const visitor = await (await openContext()).newPage();
    const username = uniq("selfreg");
    await visitor.goto("/register");
    await expect(visitor.getByRole("heading", { name: "Create an account" })).toBeVisible();
    await visitor.getByLabel("Username").fill(username);
    await visitor.getByLabel("Display name").fill("Self Registered");
    await visitor.getByLabel("Password", { exact: true }).fill(USER_PASSWORD);
    await visitor.getByLabel("Confirm password").fill(USER_PASSWORD);
    await visitor.getByRole("button", { name: "Create account" }).click();
    await expectHome(visitor);
    expect((await admin.get("/api/admin/users")).body.map((u: { username: string }) => u.username)).toContain(username);
  });

  test("by invite: an invite link made in the admin area creates an account that lands in the project", { tag: "@smoke" }, async ({ openContext, admin, newProject, shot }) => {
    expect((await admin.patch("/api/admin/settings", { registration: "invite" })).status).toBe(200);
    const project = await newProject(admin, { name: uniq("invite-proj"), files: { "main.typ": "= Invited\n" } });

    // /register is closed in this mode; the invite is the way in
    const anonCtx = await openContext();
    const reg = await anonCtx.newPage();
    await reg.goto("/register");
    await expect(reg.getByRole("heading", { name: "Registration is closed" })).toBeVisible();

    const adminPage = await (await openContext(admin)).newPage();
    await adminPage.goto("/admin/invites");
    await adminPage.getByRole("button", { name: "New invite" }).click();
    const dlg = adminPage.getByRole("dialog", { name: "New invite" });
    await dlg.getByLabel(/Also give access to a project/).selectOption({ label: project.name });
    await dlg.getByLabel("Their role on it").selectOption("viewer");
    await dlg.getByLabel(/^Note/).fill("welcome to the e2e project");
    await dlg.getByRole("button", { name: /Create invite/ }).click();
    const made = adminPage.getByRole("dialog", { name: "Invite link" });
    const url = await made.getByRole("textbox", { name: "Invite link" }).inputValue();
    expect(url).toMatch(/\/invite\/[A-Za-z0-9_-]{20,}/);
    await made.getByRole("button", { name: "Done" }).click();

    const invitee = await (await openContext()).newPage();
    await invitee.goto(new URL(url).pathname);
    await expect(invitee.getByRole("heading", { name: "Create your account" })).toBeVisible();
    await expect(invitee.getByText("welcome to the e2e project")).toBeVisible();
    await shot(invitee, "invite-page");
    const username = uniq("invitee");
    await invitee.getByLabel("Username").fill(username);
    await invitee.getByLabel("Password", { exact: true }).fill(USER_PASSWORD);
    await invitee.getByLabel("Confirm password").fill(USER_PASSWORD);
    await invitee.getByRole("button", { name: "Create account" }).click();
    await expect(invitee).toHaveURL(new RegExp(`/p/${project.id}$`));
    await expect(invitee.getByText("View only")).toBeVisible();

    // an invite works once
    const again = await (await openContext()).newPage();
    await again.goto(new URL(url).pathname);
    await expect(again.getByRole("heading", { name: "This invite was already used" })).toBeVisible();
  });

  test("a project invite link with registration closed is refused again", async ({ admin, server }) => {
    expect((await admin.patch("/api/admin/settings", { registration: "closed" })).status).toBe(200);
    const anon = await Api.create(server.url);
    const r = await admin.post("/api/admin/invites", { expires: "1d" });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("registration_closed");
    await anon.dispose();
  });

  test("guest edit links can be switched off by the admin", async ({ admin, newUser, newProject }) => {
    const owner = await newUser();
    const p = await newProject(owner, { name: uniq("guest-edit") });
    expect((await admin.patch("/api/admin/settings", { guestEditLinks: false })).status).toBe(200);
    try {
      const refused = await owner.api.post(`/api/projects/${p.id}/shares`, { role: "editor", expires: "1d" });
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe("guest_edit_disabled");
      // an editor link that needs sign-in is still fine
      const ok = await createShare(owner.api, p.id, { role: "editor", requireAccount: true });
      expect(ok.token.length).toBeGreaterThan(20);
    } finally {
      await admin.patch("/api/admin/settings", { guestEditLinks: true });
    }
  });
});
