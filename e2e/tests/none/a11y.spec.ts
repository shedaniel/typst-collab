import { test, expect, editorOf, uniq } from "../../support/fixtures.ts";
import { checkA11y } from "../../support/a11y.ts";
import { waitForPreview } from "../../support/workspace.ts";

test.describe("accessibility (axe) and screenshots, none mode", () => {
  test("home", { tag: "@smoke" }, async ({ page, newProject, shot }, testInfo) => {
    const p = await newProject(undefined, { name: uniq("axe-home") });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: new RegExp(p.name) })).toBeVisible();
    await shot(page, "a11y-home");
    await checkA11y(page, testInfo, "home");
  });

  test("workspace", { tag: "@smoke" }, async ({ page, newProject, shot }, testInfo) => {
    const p = await newProject(undefined, { name: uniq("axe-ws"), template: "article" });
    await page.goto(`/p/${p.id}`);
    await expect(editorOf(page)).toBeVisible();
    await waitForPreview(page);
    await shot(page, "a11y-workspace");
    await checkA11y(page, testInfo, "workspace");
  });

  test("dialogs: new project, versions", async ({ page, newProject, shot }, testInfo) => {
    const p = await newProject(undefined, { name: uniq("axe-dlg") });
    await page.goto("/");
    await page.getByRole("button", { name: "New project" }).first().click();
    await expect(page.getByRole("dialog", { name: "New project" })).toBeVisible();
    await shot(page, "a11y-new-project");
    await checkA11y(page, testInfo, "new-project", { include: "dialog[open]" });
    await page.keyboard.press("Escape");

    await page.goto(`/p/${p.id}`);
    await expect(editorOf(page)).toBeVisible();
    await page.getByRole("button", { name: "Version history" }).click();
    await expect(page.getByRole("dialog", { name: "Version history" })).toBeVisible();
    await shot(page, "a11y-versions");
    await checkA11y(page, testInfo, "versions", { include: "dialog[open]" });
  });
});
