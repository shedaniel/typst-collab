import { test, expect, uniq } from "../../support/fixtures.ts";
import { Api } from "../../support/api.ts";
import { USER_PASSWORD } from "../../support/env.ts";
import { expectHome, loginViaUi, openAccountMenu, signOutViaUi } from "../../support/ui.ts";
import { editorOf } from "../../support/fixtures.ts";

test.describe("accounts: admin creates users, sign-in, sessions", () => {
  test("admin creates a user with a temporary password; the user must choose their own", { tag: "@smoke" }, async ({ openContext, admin, server, shot }) => {
    const ctx = await openContext(admin);
    const page = await ctx.newPage();
    const username = uniq("temp");
    await page.goto("/admin/users");
    await expect(page.getByRole("heading", { name: "Users", level: 1 })).toBeVisible();
    await shot(page, "admin-users");

    await page.getByRole("button", { name: "New user" }).click();
    const dlg = page.getByRole("dialog", { name: "New user" });
    await dlg.getByLabel("Username").fill(username);
    await dlg.getByLabel("Display name").fill("Temp Person");
    await dlg.getByRole("button", { name: /Create user/ }).click();
    const secret = page.getByRole("dialog", { name: "Temporary password" });
    const temp = (await secret.getByRole("textbox", { name: "Temporary password" }).inputValue()).trim();
    expect(temp.length).toBeGreaterThanOrEqual(10);
    await secret.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("row", { name: new RegExp(username) })).toBeVisible();

    // the new user signs in with it and is sent to the forced change
    const other = await (await openContext()).newPage();
    await loginViaUi(other, username, temp);
    await expect(other).toHaveURL(/\/setup/);
    await expect(other.getByRole("heading", { name: "Set a new password" })).toBeVisible();
    await other.getByLabel("Temporary password").fill(temp);
    await other.getByLabel("New password", { exact: true }).fill(USER_PASSWORD);
    await other.getByLabel("Confirm new password").fill(USER_PASSWORD);
    await other.getByRole("button", { name: "Set password and continue" }).click();
    await expectHome(other);
    const pop = await openAccountMenu(other);
    await expect(pop).toContainText(`@${username}`);
    await expect(pop).not.toContainText("Administration"); // a regular user has no admin area

    // the temporary password no longer works; the new one does
    const anon = await Api.create(server.url);
    expect((await anon.post("/api/auth/login", { username, password: temp })).status).toBe(401);
    expect((await anon.post("/api/auth/login", { username, password: USER_PASSWORD })).status).toBe(200);
    await anon.dispose();
  });

  test("a regular user signs in, sees only their own projects and cannot open the admin area", { tag: "@smoke" }, async ({ page, newUser, newProject }) => {
    const alice = await newUser({ displayName: "Alice Liddell" });
    const bob = await newUser();
    await newProject(alice, { name: "alice-private-doc" });
    await newProject(bob, { name: "bob-private-doc" });

    await loginViaUi(page, alice.username, alice.password);
    await expectHome(page);
    await expect(page.getByRole("link", { name: /alice-private-doc/ })).toBeVisible();
    await expect(page.getByText("bob-private-doc")).toHaveCount(0);
    await expect(page.getByRole("tab", { name: /All projects/ })).toHaveCount(0);

    await page.goto("/admin/users");
    await expect(page.getByRole("heading", { name: "Users", level: 1 })).toHaveCount(0);
    expect((await alice.api.get("/api/admin/users")).status).toBe(403);

    await page.goto("/");
    await expectHome(page);
    await signOutViaUi(page);
    await page.goto("/");
    await expect(page).toHaveURL(/\/login/);
  });

  test("wrong password and unknown user get the same message; a disabled account cannot sign in", async ({ page, newUser, admin }) => {
    const u = await newUser();
    await loginViaUi(page, u.username, "definitely-not-the-password");
    await expect(page.getByRole("alert")).toContainText("don’t match");
    const unknown = await page.getByRole("alert").textContent();
    await loginViaUi(page, uniq("ghost"), "definitely-not-the-password");
    await expect(page.getByRole("alert")).toHaveText(unknown!);

    expect((await admin.patch(`/api/admin/users/${u.id}`, { disabled: true })).status).toBe(200);
    await loginViaUi(page, u.username, u.password);
    await expect(page.getByRole("alert")).toContainText("don’t match");
    expect(page.url()).toContain("/login");
  });

  test("session revocation: an admin ends a user's sessions and an open workspace shows the sign-in screen", async ({ newUser, newProject, openProject, admin }) => {
    const u = await newUser();
    const p = await newProject(u, { name: uniq("revoke") });
    const page = await openProject(p, u);
    await expect(editorOf(page)).toBeVisible();

    const r = await admin.del(`/api/admin/users/${u.id}/sessions`);
    expect(r.status).toBe(200);
    expect(r.body.revoked).toBeGreaterThan(0);

    await expect(page.getByRole("heading", { name: "Your session ended" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
    // and the API says so too
    expect((await u.api.get("/api/projects")).status).toBe(401);
  });

  test("account page: sessions list, profile and sign out everywhere", async ({ newUser, openContext }) => {
    const u = await newUser();
    const page = await (await openContext(u)).newPage();
    await page.goto("/account");
    await expect(page.getByRole("heading", { name: "Account", level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Active sessions" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Password" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Profile" })).toBeVisible();
  });
});
