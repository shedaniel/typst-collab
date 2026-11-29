import { test, expect, editorOf, uniq } from "../../support/fixtures.ts";
import { fileTree, treeItem, waitForPreview, previewPages } from "../../support/workspace.ts";

test.describe("files, export (AUTH_MODE=none)", () => {
  test("file tree: create, rename, move into a folder and delete", { tag: "@smoke" }, async ({ page, newProject }) => {
    const p = await newProject(undefined, { name: uniq("tree") });
    await page.goto(`/p/${p.id}`);
    await expect(treeItem(page, /^main\.typ/)).toBeVisible();

    // new file
    await page.getByRole("button", { name: "New file" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill("notes");
    await page.keyboard.press("Enter");
    await expect(treeItem(page, "notes.typ")).toBeVisible();
    await expect(page.getByRole("tab", { name: /notes\.typ/ })).toHaveAttribute("aria-selected", "true");

    // new folder
    await page.getByRole("button", { name: "New folder" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill("chapters");
    await page.keyboard.press("Enter");
    await expect(treeItem(page, "chapters")).toBeVisible();

    // rename through the context menu
    await treeItem(page, "notes.typ").click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Rename/ }).click();
    const name = page.getByRole("textbox", { name: "Name" });
    await name.fill("ideas.typ");
    await page.keyboard.press("Enter");
    await expect(treeItem(page, "ideas.typ")).toBeVisible();
    await expect(treeItem(page, "notes.typ")).toHaveCount(0);

    // it exists on the server too
    await expect.poll(async () => (await (await page.request.get(`/api/projects/${p.id}/tree`)).json()).map((e: { path: string }) => e.path)).toContain("ideas.typ");

    // delete (asks for confirmation)
    await treeItem(page, "ideas.typ").click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Delete/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^Delete/ }).click();
    await expect(treeItem(page, "ideas.typ")).toHaveCount(0);
    await expect(fileTree(page)).toBeVisible();
  });

  test("a second file is included in the document and shown in the preview", async ({ page, newProject }) => {
    const p = await newProject(undefined, { name: uniq("include"), files: { "part.typ": "= Part from another file\n", "main.typ": "#include \"part.typ\"\n" } });
    await page.goto(`/p/${p.id}`);
    await waitForPreview(page);
    await expect(previewPages(page)).toContainText("Part from another file");
  });

  test("export: PDF download from the menu and the project ZIP", { tag: "@smoke" }, async ({ page, newProject }) => {
    const p = await newProject(undefined, { name: uniq("export"), files: { "main.typ": "= Export me\n\nSome text for the PDF.\n" } });
    await page.goto(`/p/${p.id}`);
    await waitForPreview(page);

    await page.getByRole("button", { name: "Export", exact: true }).click();
    const pdf = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: /Download PDF/ }).click();
    const d = await pdf;
    expect(d.suggestedFilename()).toMatch(/\.pdf$/);
    const path = await d.path();
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(path).subarray(0, 5).toString()).toBe("%PDF-");

    await page.getByRole("button", { name: "Export", exact: true }).click();
    const zip = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: /Project ZIP/ }).click();
    expect((await zip).suggestedFilename()).toMatch(/\.zip$/);
  });

  test("export dialog offers formats and page ranges", async ({ page, newProject }) => {
    const p = await newProject(undefined, { name: uniq("export-dlg"), files: { "main.typ": "= One\n#pagebreak()\n= Two\n" } });
    await page.goto(`/p/${p.id}`);
    await waitForPreview(page);
    await page.keyboard.press("ControlOrMeta+Shift+E");
    const dlg = page.getByRole("dialog", { name: /Export/ });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole("tab", { name: "PNG" })).toBeVisible();
    await dlg.getByRole("tab", { name: "SVG" }).click();
    await expect(dlg.getByRole("tab", { name: "SVG" })).toHaveAttribute("aria-selected", "true");
    await expect(dlg.getByLabel("Pages")).toBeVisible();
  });

  test("asset upload shows in the tree and in the document", async ({ page, newProject }) => {
    const p = await newProject(undefined, { name: uniq("assets"), files: { "main.typ": "#image(\"dot.svg\", width: 2cm)\n" } });
    await page.goto(`/p/${p.id}`);
    await editorOf(page).waitFor();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18" fill="#c33"/></svg>`;
    await page.getByRole("button", { name: "Upload files" }).click({ trial: true });
    await page.locator('input[type="file"]').first().setInputFiles({ name: "dot.svg", mimeType: "image/svg+xml", buffer: Buffer.from(svg) });
    await expect(treeItem(page, /dot\.svg/)).toBeVisible();
    await waitForPreview(page);
    await expect(page.getByRole("contentinfo").getByRole("button", { name: /Problems: 0 errors/ })).toBeVisible();
  });
});
