import { test, expect, editorOf, createShare, uniq } from "../../support/fixtures.ts";

const DOC = "= Link doc\n\nText behind a share link.\n";

test.describe("share links and guests", () => {
  test("owner creates an editor link in the Share dialog; a guest joins by name and collaborates", { tag: "@smoke" }, async ({ newUser, newProject, openProject, openContext, shot }) => {
    const owner = await newUser();
    const p = await newProject(owner, { name: uniq("link-edit"), files: { "main.typ": DOC } });
    const a = await openProject(p, owner);

    await a.getByRole("button", { name: "Share", exact: true }).click();
    const dlg = a.getByRole("dialog", { name: /^Share/ });
    await dlg.getByRole("tab", { name: "Links" }).click();
    await dlg.getByRole("button", { name: "New link" }).click();
    await dlg.getByLabel("Can", { exact: true }).selectOption("editor");
    await dlg.getByLabel("Label").fill("reviewers");
    await dlg.getByRole("button", { name: "Create link" }).click();
    const url = await dlg.getByRole("textbox", { name: "Share link" }).inputValue();
    expect(url).toMatch(/\/s\/[A-Za-z0-9_-]{20,}/);
    await dlg.locator(".share__created").getByRole("button", { name: "Done" }).click();
    await expect(dlg.getByRole("list", { name: "Share links" })).toContainText("reviewers");
    await a.keyboard.press("Escape");

    // the guest: no account, a name of their choice
    const guestPage = await (await openContext()).newPage();
    await guestPage.goto(new URL(url).pathname);
    await expect(guestPage.getByRole("heading", { name: p.name })).toBeVisible();
    await expect(guestPage.getByText("You can edit this project together")).toBeVisible();
    await shot(guestPage, "guest-entry");
    await guestPage.getByLabel("Your name").fill("Gary Guest");
    await guestPage.getByRole("button", { name: "Continue as guest" }).click();
    await expect(guestPage).toHaveURL(new RegExp(`/p/${p.id}$`));
    await expect(editorOf(guestPage)).toContainText("Text behind a share link");
    await expect(guestPage.getByText("Guest", { exact: true }).first()).toBeVisible();

    // both see each other and edit together
    await expect(a.getByRole("group", { name: "2 people in this project" })).toBeVisible();
    await editorOf(guestPage).click();
    await guestPage.keyboard.press("ControlOrMeta+End");
    await guestPage.keyboard.type("typed by the guest");
    await expect(editorOf(a)).toContainText("typed by the guest");
    await a.getByRole("button", { name: /Gary Guest \(guest\)/ }).first().waitFor();

    await editorOf(a).click();
    await a.keyboard.press("ControlOrMeta+End");
    await a.keyboard.press("Enter");
    await a.keyboard.type("typed by the owner");
    await expect(editorOf(guestPage)).toContainText("typed by the owner");
  });

  test("a viewer link opens the project read-only", { tag: "@smoke" }, async ({ newUser, newProject, openContext }) => {
    const owner = await newUser();
    const p = await newProject(owner, { name: uniq("link-view"), files: { "main.typ": DOC } });
    const link = await createShare(owner.api, p.id, { role: "viewer" });
    const page = await (await openContext()).newPage();
    await page.goto(link.path);
    await expect(page.getByText("You can read this project and download it.")).toBeVisible();
    await page.getByRole("button", { name: "Continue as guest" }).click();
    await expect(page).toHaveURL(new RegExp(`/p/${p.id}$`));
    await expect(page.getByText("View only")).toBeVisible();
    await expect(editorOf(page)).toHaveAttribute("aria-readonly", "true");
    await editorOf(page).click();
    await page.keyboard.type("guest edit attempt");
    await expect.poll(async () => (await owner.api.get(`/api/projects/${p.id}/files/main.typ`)).body).toBe(DOC);
  });

  test("revoking a link ends the guest's session on the spot", { tag: "@smoke" }, async ({ newUser, newProject, openContext, shot }) => {
    const owner = await newUser();
    const p = await newProject(owner, { name: uniq("link-revoke"), files: { "main.typ": DOC } });
    const link = await createShare(owner.api, p.id, { role: "editor" });
    const page = await (await openContext()).newPage();
    await page.goto(link.path);
    await page.getByRole("button", { name: "Continue as guest" }).click();
    await expect(editorOf(page)).toBeVisible();

    const r = await owner.api.patch(`/api/projects/${p.id}/shares/${link.id}`, { revoked: true });
    expect(r.status).toBe(200);

    await expect(page.getByRole("heading", { name: "This link was turned off" })).toBeVisible({ timeout: 30_000 });
    await shot(page, "guest-link-revoked");
    // nobody can use the address any more
    await page.goto(link.path);
    await expect(page.getByRole("heading", { name: "This link was turned off" })).toBeVisible();
  });

  test("an expired link says so", async ({ newUser, newProject, openContext }) => {
    const owner = await newUser();
    const p = await newProject(owner, { name: uniq("link-expired") });
    const link = await createShare(owner.api, p.id, { role: "viewer", expires: undefined, expiresAt: Date.now() + 2500 });
    // poll the owner's list (the public resolve endpoint is rate limited per address and shared by every share test)
    await expect.poll(async () => (await owner.api.get(`/api/projects/${p.id}/shares`)).body.find((l: { id: string }) => l.id === link.id)?.status, { message: "the link expires", timeout: 15_000 }).toBe("expired");
    const page = await (await openContext()).newPage();
    await page.goto(link.path);
    await expect(page.getByRole("heading", { name: "This link has expired" })).toBeVisible();
  });

  test("a link that needs an account sends guests to sign in", async ({ newUser, newProject, openContext }) => {
    const owner = await newUser();
    const member = await newUser();
    const p = await newProject(owner, { name: uniq("link-account") });
    const link = await createShare(owner.api, p.id, { role: "commenter", requireAccount: true });
    const guest = await (await openContext()).newPage();
    await guest.goto(link.path);
    await expect(guest.getByText("wants everyone who opens this link to have an account")).toBeVisible();
    await expect(guest.getByRole("link", { name: "Sign in to continue" })).toBeVisible();

    const signedIn = await (await openContext(member)).newPage();
    await signedIn.goto(link.path);
    await signedIn.getByRole("button", { name: /Join project|Open project/ }).click();
    await expect(signedIn).toHaveURL(new RegExp(`/p/${p.id}$`));
    await expect(signedIn.getByText("Comment only")).toBeVisible();
    // joining recorded a membership
    expect((await owner.api.get(`/api/projects/${p.id}/members`)).body.members).toEqual([expect.objectContaining({ username: member.username, role: "commenter" })]);
  });

  test("guests cannot reach anything but the shared project", async ({ newUser, newProject, openContext }) => {
    const owner = await newUser();
    const p = await newProject(owner, { name: uniq("link-scope") });
    const other = await newProject(owner, { name: uniq("link-other") });
    const link = await createShare(owner.api, p.id, { role: "editor" });
    const ctx = await openContext();
    const page = await ctx.newPage();
    await page.goto(link.path);
    await page.getByRole("button", { name: "Continue as guest" }).click();
    await expect(editorOf(page)).toBeVisible();
    expect((await ctx.request.get(`/api/projects/${other.id}/tree`)).status()).toBe(404);
    expect((await ctx.request.get("/api/projects")).status()).toBe(403);
    expect((await ctx.request.get("/api/admin/users")).status()).toBe(403);
    expect((await ctx.request.get(`/api/projects/${p.id}/tree`)).status()).toBe(200);
  });
});
