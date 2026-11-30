import { test, expect, editorOf, uniq } from "../../support/fixtures.ts";
import { editorText } from "../../support/workspace.ts";

const DOC = "= Shared doc\n\nOriginal text of the project.\n";

test.describe("sharing with accounts: member roles", () => {
  test("owner adds members from the Share dialog and changes their role", { tag: "@smoke" }, async ({ newUser, newProject, openProject, shot }) => {
    const owner = await newUser({ displayName: "Olivia Owner" });
    const guest = await newUser({ displayName: "Victor Viewer" });
    const p = await newProject(owner, { name: uniq("share-dlg"), files: { "main.typ": DOC } });
    const page = await openProject(p, owner);
    await page.getByRole("button", { name: "Share", exact: true }).click();
    const dlg = page.getByRole("dialog", { name: /^Share/ });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole("region", { name: "Ownership" }).or(dlg.locator(".own"))).toContainText("Olivia Owner");

    await dlg.getByRole("combobox", { name: "Add by username" }).fill(guest.username);
    await dlg.getByRole("option", { name: new RegExp(guest.username) }).getByRole("button").click();
    await dlg.getByLabel("Role", { exact: true }).selectOption("viewer");
    await dlg.getByRole("button", { name: "Add", exact: true }).click();
    await expect(dlg.getByRole("list", { name: "People with access" })).toContainText("Victor Viewer");
    await shot(page, "share-dialog");

    const members = await owner.api.get(`/api/projects/${p.id}/members`);
    expect(members.body.members).toEqual([expect.objectContaining({ username: guest.username, role: "viewer" })]);

    await dlg.getByLabel("Role of Victor Viewer").selectOption("editor");
    await expect.poll(async () => (await owner.api.get(`/api/projects/${p.id}/members`)).body.members[0].role).toBe("editor");

    await dlg.getByRole("button", { name: "Remove Victor Viewer" }).click();
    await page.getByRole("dialog").filter({ hasText: /^Remove Victor/ }).getByRole("button", { name: "Remove", exact: true }).click();
    await expect.poll(async () => (await owner.api.get(`/api/projects/${p.id}/members`)).body.members).toHaveLength(0);
  });

  test("viewer: read-only editor with a 'View only' chip", { tag: "@smoke" }, async ({ newUser, newProject, openProject, shot }) => {
    const owner = await newUser();
    const viewer = await newUser();
    const p = await newProject(owner, { name: uniq("viewer"), files: { "main.typ": DOC } });
    await owner.api.put(`/api/projects/${p.id}/members`, { username: viewer.username, role: "viewer" });

    const page = await openProject(p, viewer);
    await expect(page.getByText("View only")).toBeVisible();
    await expect(editorOf(page)).toContainText("Original text");
    await expect(editorOf(page)).toHaveAttribute("aria-readonly", "true");
    await expect(page.getByRole("button", { name: "Share", exact: true })).toHaveCount(0); // only owners manage sharing
    await expect(page.getByRole("button", { name: "New file" })).toBeDisabled();
    await shot(page, "workspace-viewer");

    // typing does nothing to the document
    await editorOf(page).click();
    await page.keyboard.type("should not appear");
    expect(await editorText(page)).not.toContain("should not appear");
    expect((await owner.api.get(`/api/projects/${p.id}/files/main.typ`)).body).not.toContain("should not appear");
    // read access (and the export) still work
    expect((await viewer.api.get(`/api/projects/${p.id}/export.zip`)).status).toBe(200);
  });

  test("commenter: can comment but not type", async ({ newUser, newProject, openProject }) => {
    const owner = await newUser();
    const commenter = await newUser({ displayName: "Carla Commenter" });
    const p = await newProject(owner, { name: uniq("commenter"), files: { "main.typ": DOC } });
    await owner.api.put(`/api/projects/${p.id}/members`, { username: commenter.username, role: "commenter" });

    const page = await openProject(p, commenter);
    await expect(page.getByText("Comment only")).toBeVisible();
    await expect(editorOf(page)).toHaveAttribute("aria-readonly", "true");

    // comment on a selection through the context menu
    await page.locator(".cm-line", { hasText: "Original text" }).getByText("Original text of the project.").dblclick({ position: { x: 20, y: 8 } });
    await page.locator(".cm-content").click({ button: "right", position: { x: 20, y: 70 } });
    await page.getByRole("menuitem", { name: /^Comment/ }).click();
    const composer = page.locator(".thread--compose");
    await composer.getByRole("textbox", { name: "Comment" }).fill("A note from the commenter");
    await composer.getByRole("button", { name: "Comment", exact: true }).click();
    await expect.poll(async () => (await owner.api.get(`/api/projects/${p.id}/threads`)).body.map((t: any) => t.messages[0].text)).toContain("A note from the commenter");
    const thread = (await owner.api.get(`/api/projects/${p.id}/threads`)).body[0];
    expect(thread.author.userId ?? thread.messages[0].author?.userId).toBe(commenter.id);

    // typing is dropped
    await editorOf(page).click();
    await page.keyboard.type("nope");
    expect((await owner.api.get(`/api/projects/${p.id}/files/main.typ`)).body).toBe(DOC);
  });

  test("editor: edits live together with the owner", async ({ newUser, newProject, openProject }) => {
    const owner = await newUser();
    const editor = await newUser();
    const p = await newProject(owner, { name: uniq("editor"), files: { "main.typ": DOC } });
    await owner.api.put(`/api/projects/${p.id}/members`, { username: editor.username, role: "editor" });
    const a = await openProject(p, owner);
    const b = await openProject(p, editor);
    await expect(a.getByRole("group", { name: "2 people in this project" })).toBeVisible();
    await expect(b.getByText("View only")).toHaveCount(0);
    await editorOf(b).click();
    await b.keyboard.press("ControlOrMeta+End");
    await b.keyboard.type("added by the editor");
    await expect(editorOf(a)).toContainText("added by the editor");
    await expect.poll(async () => (await owner.api.get(`/api/projects/${p.id}/files/main.typ`)).body).toContain("added by the editor");
  });

  test("a project that is not shared is 'not found' for everyone else; sharing lists it under 'Shared with me'", async ({ newUser, newProject, openContext }) => {
    const owner = await newUser();
    const other = await newUser();
    const p = await newProject(owner, { name: uniq("private") });
    const page = await (await openContext(other)).newPage();
    await page.goto(`/p/${p.id}`);
    await expect(page.getByRole("heading", { name: "Project not found, or no access" })).toBeVisible();

    await owner.api.put(`/api/projects/${p.id}/members`, { username: other.username, role: "viewer" });
    await page.goto("/?tab=shared");
    await expect(page.getByRole("link", { name: new RegExp(p.name) })).toBeVisible();
  });
});
