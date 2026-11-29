import { test, expect, uniq } from "../../support/fixtures.ts";
import { toast, treeItem } from "../../support/workspace.ts";

// The `limits` server runs with MAX_FILES_PER_PROJECT=3 (set by the global setup).
test.describe("limits (MAX_FILES_PER_PROJECT=3)", () => {
  test("file limit per project: the file that goes over it is refused (UI and API)", async ({ admin, newUser, newProject, openProject }) => {
    const owner = await newUser();
    const p = await newProject(owner, { name: uniq("filelimit"), files: { "main.typ": "= Limit\n" } });
    const page = await openProject(p, owner);
      for (const name of ["one", "two"]) {
        await page.getByRole("button", { name: "New file" }).click();
        await page.getByRole("textbox", { name: "Name" }).fill(name);
        await page.keyboard.press("Enter");
        await expect(treeItem(page, `${name}.typ`)).toBeVisible();
      }
      await page.getByRole("button", { name: "New file" }).click();
      await page.getByRole("textbox", { name: "Name" }).fill("three");
      await page.keyboard.press("Enter");
      await expect(toast(page, /reached the 3 file limit/)).toBeVisible();

      const r = await owner.api.call("PUT", `/api/projects/${p.id}/files/four.typ`, { data: "x", headers: { "content-type": "text/plain" } });
      expect(r.status).toBe(413);
      expect(r.body.error.code).toBe("file_limit");
      expect(r.body.error.details.limit).toBe(3);
  });

  test("project limit per user", async ({ admin, newUser }) => {
    const u = await newUser();
    expect((await admin.patch(`/api/admin/users/${u.id}`, { maxProjects: 1 })).status).toBe(200);
    expect((await u.api.post("/api/projects", { name: uniq("first"), templateId: "blank" })).status).toBe(201);
    const r = await u.api.post("/api/projects", { name: uniq("second"), templateId: "blank" });
    expect(r.status).toBe(413);
    expect(r.body.error.code).toBe("quota_exceeded");
    expect(r.body.error.details.what).toBe("projects");
  });
});
