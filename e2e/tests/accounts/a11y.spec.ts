import { test, expect, editorOf, uniq } from "../../support/fixtures.ts";
import { checkA11y } from "../../support/a11y.ts";
import { waitForPreview } from "../../support/workspace.ts";

test.describe("accessibility (axe) and screenshots, accounts mode", () => {
  test("login page", { tag: "@smoke" }, async ({ page, shot }, testInfo) => {
    await page.goto("/login");
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    await shot(page, "a11y-login");
    await checkA11y(page, testInfo, "login");
  });

  test("home (My projects)", { tag: "@smoke" }, async ({ newUser, newProject, openContext, shot }, testInfo) => {
    const u = await newUser({ displayName: "Axe Person" });
    const p = await newProject(u, { name: uniq("axe-home") });
    const page = await (await openContext(u)).newPage();
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: new RegExp(p.name) })).toBeVisible();
    await shot(page, "a11y-home");
    await checkA11y(page, testInfo, "home");
  });

  test("workspace and share dialog", { tag: "@smoke" }, async ({ newUser, newProject, openProject, shot }, testInfo) => {
    const u = await newUser();
    const p = await newProject(u, { name: uniq("axe-ws"), template: "article" });
    const page = await openProject(p, u);
    await expect(editorOf(page)).toBeVisible();
    await waitForPreview(page);
    await shot(page, "a11y-workspace");
    await checkA11y(page, testInfo, "workspace");

    await page.getByRole("button", { name: "Share", exact: true }).click();
    const dlg = page.getByRole("dialog", { name: /^Share/ });
    await expect(dlg).toBeVisible();
    await shot(page, "a11y-share-dialog");
    await checkA11y(page, testInfo, "share-dialog", { include: "dialog[open]" });
    await dlg.getByRole("tab", { name: "Links" }).click();
    await dlg.getByRole("button", { name: "New link" }).click();
    await checkA11y(page, testInfo, "share-dialog-new-link", { include: "dialog[open]" });
  });

  test("account page and admin users (screenshots)", async ({ admin, openContext, shot }, testInfo) => {
    const page = await (await openContext(admin)).newPage();
    await page.goto("/account");
    await expect(page.getByRole("heading", { name: "Account", level: 1 })).toBeVisible();
    await shot(page, "account");
    await checkA11y(page, testInfo, "account");
    await page.goto("/admin/users");
    await expect(page.getByRole("heading", { name: "Users", level: 1 })).toBeVisible();
    await shot(page, "admin-users");
    await checkA11y(page, testInfo, "admin-users");
  });
});
