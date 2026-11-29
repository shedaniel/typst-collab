import { test, expect, editorOf, setEditorText, uniq } from "../../support/fixtures.ts";
import { editorText, openSidebarTab, previewPages, waitForPreview } from "../../support/workspace.ts";

const selfName = async (page: import("@playwright/test").Page) =>
  ((await page.getByRole("button", { name: /^Profile: / }).getAttribute("aria-label")) ?? "").replace(/^Profile: /, "");

test.describe("collaboration (AUTH_MODE=none)", () => {
  test("two browsers: text syncs both ways, presence and the remote cursor flag show", { tag: "@smoke" }, async ({ newProject, openProject, shot }) => {
    const p = await newProject(undefined, { name: uniq("collab"), files: { "main.typ": "= Shared\n\nline one\n" } });
    const a = await openProject(p);
    const b = await openProject(p);
    await expect(editorOf(a)).toContainText("line one");
    await expect(editorOf(b)).toContainText("line one");

    // presence: both see two people
    await expect(a.getByRole("group", { name: "2 people in this project" })).toBeVisible();
    await expect(b.getByRole("group", { name: "2 people in this project" })).toBeVisible();

    // A types at the end; B sees it
    await editorOf(a).click();
    await a.keyboard.press("ControlOrMeta+End");
    await a.keyboard.type("typed by A");
    await expect(editorOf(b)).toContainText("typed by A");

    // B answers on a new line; A sees it
    await editorOf(b).click();
    await b.keyboard.press("ControlOrMeta+End");
    await b.keyboard.press("Enter");
    await b.keyboard.type("typed by B");
    await expect(editorOf(a)).toContainText("typed by B");
    await expect.poll(() => editorText(a)).toBe(await editorText(b));

    // A's cursor shows up in B with A's name on the flag
    const nameA = await selfName(a);
    await a.keyboard.type(" and more");
    await expect(b.locator(".cm-ySelectionInfo", { hasText: nameA }).first()).toBeAttached();
    await expect(b.locator(".cm-ySelectionCaret").first()).toBeAttached();
    await shot(b, "collab-remote-cursor");

    // the preview of the second browser follows the shared document
    await waitForPreview(b);
    await expect(previewPages(b)).toContainText("typed by A");
  });

  test("a rename by one collaborator reaches the other", async ({ newProject, openProject }) => {
    const p = await newProject(undefined, { name: uniq("rename") });
    const a = await openProject(p);
    const b = await openProject(p);
    await a.getByRole("button", { name: p.name, exact: true }).click();
    const input = a.getByRole("textbox", { name: "Project name" });
    await input.fill(`${p.name}-renamed`);
    await input.press("Enter");
    await expect(b.getByRole("button", { name: `${p.name}-renamed`, exact: true })).toBeVisible();
  });
});

test.describe("comments (AUTH_MODE=none)", () => {
  test("comment on a selection, reply from a second browser, resolve", { tag: "@smoke" }, async ({ newProject, openProject, shot }) => {
    const p = await newProject(undefined, { name: uniq("comments"), files: { "main.typ": "= Comments\n\nThe quick brown fox jumps.\n" } });
    const a = await openProject(p);
    const b = await openProject(p);
    await expect(editorOf(a)).toContainText("quick brown fox");

    // select "brown" and comment through the context menu
    await a.locator(".cm-line", { hasText: "quick brown fox" }).getByText("The quick brown fox jumps.").dblclick({ position: { x: 85, y: 8 } });
    await expect.poll(() => a.evaluate(() => getSelection()?.toString())).toMatch(/\w+/);
    await a.locator(".cm-content").click({ button: "right", position: { x: 85, y: 70 } });
    await a.getByRole("menuitem", { name: /^Comment/ }).click();
    const composer = a.locator(".thread--compose");
    await composer.getByRole("textbox", { name: "Comment" }).fill("Is this the right animal?");
    await composer.getByRole("button", { name: "Comment", exact: true }).click();

    // it shows up in the comments tab of both browsers
    await openSidebarTab(a, "Comments");
    await openSidebarTab(b, "Comments");
    await expect(a.locator(".cpanel").getByText("Is this the right animal?")).toBeVisible();
    await expect(b.locator(".cpanel").getByText("Is this the right animal?")).toBeVisible();
    await shot(a, "comments-panel");

    // B opens the thread and replies
    await b.locator(".cpanel .crow", { hasText: "Is this the right animal?" }).click();
    const reply = b.getByRole("textbox", { name: "Reply" });
    await reply.fill("Yes, it is a fox.");
    await reply.press("ControlOrMeta+Enter");
    await expect(b.locator(".thread").getByText("Yes, it is a fox.")).toBeVisible();

    // A sees the reply, then resolves the thread
    await a.locator(".cpanel .crow", { hasText: "Is this the right animal?" }).click();
    await expect(a.locator(".thread").getByText("Yes, it is a fox.")).toBeVisible();
    await a.getByRole("button", { name: "Resolve thread" }).click();
    await expect(a.locator(".cpanel .crow", { hasText: "Is this the right animal?" })).toHaveCount(0);
    await expect(b.locator(".cpanel .crow", { hasText: "Is this the right animal?" })).toHaveCount(0);
  });
});

test.describe("versions (AUTH_MODE=none)", () => {
  test("save a named version, change the text, restore", { tag: "@smoke" }, async ({ newProject, openProject }) => {
    const p = await newProject(undefined, { name: uniq("versions"), files: { "main.typ": "= Original\n\nfirst draft\n" } });
    const page = await openProject(p);
    await expect(editorOf(page)).toContainText("first draft");

    await page.getByRole("button", { name: "Version history" }).click();
    const drawer = page.getByRole("dialog", { name: "Version history" });
    await drawer.getByRole("textbox", { name: "Version name" }).fill("Before rewrite");
    await drawer.getByRole("button", { name: "Save" }).click();
    await expect(drawer.getByText("Before rewrite").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();

    await setEditorText(page, "= Rewritten\n\nsecond draft\n");
    await expect.poll(() => editorText(page)).toContain("second draft");
    // the REST view of the document agrees before we go back
    await expect.poll(async () => (await page.request.get(`/api/projects/${p.id}/files/main.typ`)).text()).toContain("second draft");

    await page.getByRole("button", { name: "Version history" }).click();
    await drawer.locator(".vrow", { hasText: "Before rewrite" }).getByRole("button", { name: "Compare" }).click();
    await page.getByRole("button", { name: /Restore this version/ }).click();
    await page.getByRole("dialog").filter({ hasText: "Restore this version?" }).getByRole("button", { name: "Restore", exact: true }).click();

    await expect.poll(() => editorText(page), { timeout: 20_000 }).toContain("first draft");
    expect(await editorText(page)).not.toContain("second draft");
    await expect.poll(async () => (await page.request.get(`/api/projects/${p.id}/files/main.typ`)).text()).toContain("first draft");
  });
});

test.describe("spell check (AUTH_MODE=none)", () => {
  test("misspelled words get a squiggle and the fix menu offers suggestions", async ({ newProject, openProject }) => {
    const p = await newProject(undefined, { name: uniq("spell"), files: { "main.typ": "= Spelling\n\nI will recieve the pakage tomorrow.\n" } });
    const page = await openProject(p);
    const squiggle = page.locator(".cm-spell", { hasText: "recieve" });
    await expect(squiggle).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("contentinfo").getByRole("button", { name: /spelling/i })).toBeVisible();
    await squiggle.click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "receive" })).toBeVisible();
    await page.getByRole("menuitem", { name: "receive" }).click();
    await expect.poll(() => editorText(page)).toContain("I will receive the pakage");
  });
});
