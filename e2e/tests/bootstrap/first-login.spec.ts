import { test, expect } from "../../support/fixtures.ts";
import { Api } from "../../support/api.ts";
import { expectHome, loginViaUi, openAccountMenu } from "../../support/ui.ts";

// One fresh instance, still in setup state (admin/admin). The tests run in order and share that state, and the very first password change
// cannot be repeated: a retry would restart the group against an instance that is no longer in setup state, so this file never retries.
test.describe.configure({ mode: "serial", retries: 0 });

const NEW_PASSWORD = "e2e-brand-new-Admin-pw-42";

test.describe("first start: default admin and forced password change", () => {
  test("setup state: only login and password change work until the default password is replaced", { tag: "@smoke" }, async ({ server }) => {
    const anon = await Api.create(server.url);
    const cfg = await anon.get("/api/auth/config");
    expect(cfg.status).toBe(200);
    expect(cfg.body).toMatchObject({ mode: "accounts", setupRequired: true });

    // the whole instance is locked down while the default password is in place, even for anonymous callers
    const locked = await anon.get("/api/projects");
    expect(locked.status).toBe(403);
    expect(locked.body.error.code).toBe("setup_required");

    // the default admin can sign in, but nothing else is usable
    const admin = await Api.create(server.url);
    const login = await admin.post("/api/auth/login", { username: "admin", password: "admin" });
    expect(login.status).toBe(200);
    expect(login.body).toMatchObject({ mustChangePassword: true, setupRequired: true });
    const blocked = await admin.get("/api/projects");
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("setup_required");
    expect((await admin.post("/api/projects", { name: "nope" })).body.error.code).toBe("setup_required");
    expect((await admin.get("/api/auth/me")).status).toBe(200); // allowed in setup state
    await admin.dispose(); await anon.dispose();
  });

  test("admin/admin leads to the forced password change, then to the home page", { tag: "@smoke" }, async ({ page, server, shot }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/login/);
    await shot(page, "login");

    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password", { exact: true }).fill("wrong-password-123");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toContainText("don’t match");

    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password", { exact: true }).fill("admin");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/setup/);
    await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
    await shot(page, "setup-forced-password");

    // too weak / not matching passwords are refused with a reason, and nothing changes
    await page.getByLabel("Current (default) password").fill("admin");
    await page.getByLabel("New password", { exact: true }).fill("short");
    await page.getByLabel("Confirm new password").fill("short");
    await page.getByRole("button", { name: "Set password and continue" }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page).toHaveURL(/\/setup/);

    await page.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
    await page.getByLabel("Confirm new password").fill(NEW_PASSWORD);
    await page.getByRole("button", { name: "Set password and continue" }).click();
    await expectHome(page);

    const pop = await openAccountMenu(page);
    await expect(pop).toContainText("@admin");
    await expect(pop).toContainText("Admin");

    // the instance is out of setup state and the old password is gone
    const anon = await Api.create(server.url);
    expect((await anon.get("/api/auth/config")).body.setupRequired).toBe(false);
    expect((await anon.post("/api/auth/login", { username: "admin", password: "admin" })).status).toBe(401);
    expect((await anon.post("/api/auth/login", { username: "admin", password: NEW_PASSWORD })).status).toBe(200);
    await anon.dispose();
  });

  test("with the new password the admin signs in and sees an empty project list", async ({ page }) => {
    await loginViaUi(page, "admin", NEW_PASSWORD);
    await expectHome(page);
    await expect(page.getByRole("tab", { name: /My projects/ })).toBeVisible();
    await expect(page.getByRole("tab", { name: /All projects/ })).toBeVisible();
  });
});
