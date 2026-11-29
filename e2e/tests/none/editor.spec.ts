import { test, expect, editorOf, setEditorText, uniq } from "../../support/fixtures.ts";
import { editorText, previewPages, waitForLsp, waitForPreview } from "../../support/workspace.ts";

test.describe("home and editor (AUTH_MODE=none)", () => {
  test("home: new project from a template opens the editor with a live preview", { tag: "@smoke" }, async ({ page, shot }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
    await shot(page, "home");

    await page.getByRole("button", { name: "New project" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New project" });
    await dialog.getByRole("radio", { name: "Article" }).click();
    const name = uniq("article");
    await dialog.getByLabel("Project name").fill(name);
    await dialog.getByRole("button", { name: "Create project" }).click();

    await expect(page).toHaveURL(/\/p\/[^/]+$/);
    await expect(editorOf(page)).toBeVisible();
    await expect(page.getByRole("button", { name }).first()).toBeVisible();
    await waitForPreview(page);
    await expect(previewPages(page)).toContainText("A Clear and Concise Title");
    await shot(page, "workspace");

    // the new project is listed on the home page
    await page.goto("/");
    await expect(page.getByRole("link", { name: new RegExp(name) })).toBeVisible();
  });

  test("typing updates the live preview", { tag: "@smoke" }, async ({ page, newProject }) => {
    const p = await newProject(undefined, { name: uniq("typing") });
    await page.goto(`/p/${p.id}`);
    await waitForPreview(page);
    await setEditorText(page, "= Heading from the e2e suite\n\nSecond paragraph about foxes.\n");
    await expect(previewPages(page)).toContainText("Heading from the e2e suite");
    await expect(previewPages(page)).toContainText("foxes");
    await page.keyboard.type(" And a typed tail.");
    await expect(previewPages(page)).toContainText("a typed tail");
  });

  test("a compile error is shown and clears when fixed", async ({ page, newProject }) => {
    const p = await newProject(undefined, { name: uniq("errors") });
    await page.goto(`/p/${p.id}`);
    await waitForPreview(page);
    await setEditorText(page, "= Broken\n\n#unknownfunction(1)\n");
    await expect(page.getByRole("contentinfo").getByRole("button", { name: /Problems: [1-9]\d* error/ })).toBeVisible({ timeout: 30_000 });
    await setEditorText(page, "= Fixed\n");
    await expect(page.getByRole("contentinfo").getByRole("button", { name: /Problems: 0 errors/ })).toBeVisible({ timeout: 30_000 });
    await expect(previewPages(page)).toContainText("Fixed");
  });

  test("tinymist completion appears while typing", { tag: "@smoke" }, async ({ page, newProject }) => {
    const p = await newProject(undefined, { name: uniq("lsp"), files: { "main.typ": "= LSP\n\n" } });
    await page.goto(`/p/${p.id}`);
    await waitForLsp(page);
    await editorOf(page).click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("#hea");
    const option = page.locator(".cm-tooltip-autocomplete").getByRole("option", { name: /heading/ }).first();
    await expect(option).toBeVisible({ timeout: 20_000 });
    await page.keyboard.press("Escape");
  });

  test("find bar finds, counts and replaces", async ({ page, newProject }) => {
    const p = await newProject(undefined, { name: uniq("find"), files: { "main.typ": "= Find\n\nalpha beta alpha gamma alpha\n" } });
    await page.goto(`/p/${p.id}`);
    await expect(editorOf(page)).toContainText("gamma");
    await editorOf(page).click();
    await page.keyboard.press("ControlOrMeta+F");
    const bar = page.getByRole("search", { name: "Find and replace" });
    await expect(bar).toBeVisible();
    await bar.getByRole("textbox", { name: "Find" }).fill("alpha");
    await expect(bar.getByRole("status")).toContainText(/3/);
    await bar.getByRole("button", { name: "Toggle replace" }).click();
    await bar.getByRole("textbox", { name: "Replace" }).fill("omega");
    await bar.getByRole("button", { name: "Replace all" }).click();
    await expect.poll(() => editorText(page)).toContain("omega beta omega gamma omega");
    await bar.getByRole("button", { name: "Close find" }).click();
    await expect(bar).toBeHidden();
  });

  test("command palette and quick open", { tag: "@smoke" }, async ({ page, newProject }) => {
    const p = await newProject(undefined, { name: uniq("palette"), files: { "chapter-two.typ": "= Two\n", "main.typ": "#include \"chapter-two.typ\"\n" } });
    await page.goto(`/p/${p.id}`);
    await expect(editorOf(page)).toBeVisible();

    // files mode (Mod-P)
    await page.keyboard.press("ControlOrMeta+P");
    const qo = page.getByRole("dialog", { name: "Quick open" });
    await expect(qo).toBeVisible();
    await qo.getByRole("combobox").fill("chapter");
    await expect(qo.getByRole("option", { name: /chapter-two\.typ/ })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(qo).toBeHidden();
    await expect(page.getByRole("tab", { name: /chapter-two\.typ/ })).toHaveAttribute("aria-selected", "true");

    // commands mode (Mod-K)
    await page.keyboard.press("ControlOrMeta+K");
    await expect(qo).toBeVisible();
    await expect(qo.getByRole("combobox")).toHaveValue(">");
    await qo.getByRole("combobox").fill(">version");
    await expect(qo.getByRole("option").first()).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: "Version history" })).toBeVisible();
  });
});
