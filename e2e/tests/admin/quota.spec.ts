import { test, expect, uniq } from "../../support/fixtures.ts";
import { toast, treeItem } from "../../support/workspace.ts";

// The file limit is an instance-wide setting of the `admin` server; the quota test only touches one user's override.
test.describe("storage quota", () => {
  test("tiny storage quota: the upload is refused with a clear message and the meter shows usage", { tag: "@smoke" }, async ({ admin, newUser, newProject, openProject, shot }) => {
    const owner = await newUser({ displayName: "Quota Person" });
    const p = await newProject(owner, { name: uniq("quota"), files: { "main.typ": "= Quota\n" } });
    expect((await admin.patch(`/api/admin/users/${owner.id}`, { storageQuotaMb: 1 })).status).toBe(200);
    const page = await openProject(p, owner);

    // a small file fits ...
    await page.locator('input[type="file"]').first().setInputFiles({ name: "small.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(300 * 1024, 7) });
    await expect(treeItem(page, /small\.bin/)).toBeVisible();

    // ... the usage is visible in the Share dialog (owner storage meter) ...
    await page.getByRole("button", { name: "Share", exact: true }).click();
    const dlg = page.getByRole("dialog", { name: /^Share/ });
    await expect(dlg.getByRole("meter", { name: "Owner storage" })).toBeVisible();
    await shot(page, "share-dialog-usage");
    await page.keyboard.press("Escape");

    // ... a bigger one does not
    await page.locator('input[type="file"]').first().setInputFiles({ name: "big.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(900 * 1024, 9) });
    await expect(toast(page, /Upload failed: big\.bin/)).toBeVisible();
    await expect(toast(page, /used all your storage|storage is over its limit/)).toBeVisible();
    await expect(treeItem(page, /big\.bin/)).toHaveCount(0);

    const usage = await owner.api.get("/api/account/usage");
    expect(usage.body.limitBytes).toBe(1024 * 1024);
    expect(usage.body.usedBytes).toBeGreaterThan(300 * 1024);

    // the same refusal over the API carries the machine-readable code
    const raw = await owner.api.call("PUT", `/api/projects/${p.id}/assets/big2.bin`, { data: Buffer.alloc(900 * 1024, 3), headers: { "content-type": "application/octet-stream" } });
    expect(raw.status).toBe(413);
    expect(raw.body.error.code).toBe("quota_exceeded");

    // an administrator raising the limit lets the upload through
    expect((await admin.patch(`/api/admin/users/${owner.id}`, { storageQuotaMb: 50 })).status).toBe(200);
    const ok = await owner.api.call("PUT", `/api/projects/${p.id}/assets/big2.bin`, { data: Buffer.alloc(900 * 1024, 3), headers: { "content-type": "application/octet-stream" } });
    expect(ok.status).toBe(200);
  });
});
