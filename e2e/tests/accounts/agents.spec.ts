import { test, expect, editorOf, uniq } from "../../support/fixtures.ts";
import { Api } from "../../support/api.ts";
import { connectMcp, toolText } from "../../support/mcp.ts";
import { toast } from "../../support/workspace.ts";

const DOC = "= Agent doc\n\nThe agent will change this sentence.\n";

test.describe("agent tokens and MCP", () => {
  test("create a token in the account page, edit a document over MCP, review the agent's change", { tag: "@smoke" }, async ({ newUser, newProject, openContext, server, shot }) => {
    const owner = await newUser({ displayName: "Token Owner" });
    const p = await newProject(owner, { name: uniq("agent"), files: { "main.typ": DOC } });
    const ctx = await openContext(owner);

    // 1. token created in the UI; the secret is shown once
    const acct = await ctx.newPage();
    await acct.goto("/account");
    await acct.getByRole("button", { name: "New token" }).click();
    const dlg = acct.getByRole("dialog", { name: "New token" });
    await dlg.getByLabel(/^Name/).fill("e2e-agent");
    await dlg.getByLabel("Projects", { exact: true }).selectOption({ label: `Only “${p.name}”` });
    await dlg.getByRole("button", { name: /Create token/ }).click();
    const token = await acct.getByRole("textbox", { name: "Token" }).inputValue();
    expect(token).toMatch(/^tcp_[A-Za-z0-9_-]{43}$/);
    await acct.getByRole("button", { name: "Done" }).click();
    await expect(acct.getByRole("list", { name: "Agent tokens" })).toContainText("e2e-agent");
    // the plaintext is not shown again anywhere
    await expect(acct.locator("body")).not.toContainText(token);
    const listed = await owner.api.get("/api/account/tokens");
    expect(JSON.stringify(listed.body)).not.toContain(token);
    expect(JSON.stringify(listed.body)).not.toContain("tcp_");

    // 2. the project is open in a browser while the agent works
    const page = await ctx.newPage();
    await page.goto(`/p/${p.id}`);
    await expect(editorOf(page)).toContainText("change this sentence");

    // 3. the MCP client (official SDK, Streamable HTTP, Bearer token)
    const mcp = await connectMcp(server.url, token, { name: "e2e-mcp" });
    try {
      const tools = (await mcp.listTools()).tools.map((t) => t.name);
      expect(tools).toEqual(expect.arrayContaining(["read_file", "edit_file", "write_file", "compile"]));
      const read = await mcp.callTool({ name: "read_file", arguments: { project: p.id, path: "main.typ" } });
      expect(toolText(read)).toContain("change this sentence");
      const edit = await mcp.callTool({ name: "edit_file", arguments: { project: p.id, path: "main.typ", edits: [{ oldText: "change this sentence", newText: "be edited by the agent" }] } });
      expect(edit.isError).toBeFalsy();
    } finally { await mcp.close(); }

    // 4. the edit appears live, attributed to the agent, with a review chip
    await expect(editorOf(page)).toContainText("be edited by the agent");
    const chip = page.getByRole("button", { name: /e2e-agent \(agent\).*Review/ });
    await expect(chip).toBeVisible();
    await shot(page, "agent-review-chip");
    await chip.click();
    const drawer = page.getByRole("dialog", { name: /Review e2e-agent \(agent\)/ });
    await expect(drawer).toBeVisible();
    await shot(page, "agent-review-drawer");
    await expect(drawer.getByRole("navigation", { name: "Files the agent changed" })).toContainText("main.typ");
    await drawer.getByRole("button", { name: /Mark reviewed/ }).click();
    await expect(toast(page, "Marked as reviewed")).toBeVisible();
    await expect(drawer).toBeHidden();

    // the version history / authorship knows it was the agent (REST)
    const sessions = await owner.api.get(`/api/projects/${p.id}/agent-sessions`);
    expect(sessions.body[0].actor.name).toBe("e2e-agent (agent)");
    expect(sessions.body[0].changeCount).toBeGreaterThan(0);
  });

  test("a read-only token reads and compiles but cannot write", async ({ newUser, newProject, server }) => {
    const owner = await newUser();
    const p = await newProject(owner, { name: uniq("agent-ro"), files: { "main.typ": DOC } });
    const created = await owner.api.post("/api/account/tokens", { label: "reader", scope: "read", projectId: p.id });
    expect(created.status).toBe(201);
    const mcp = await connectMcp(server.url, created.body.token);
    try {
      expect(toolText(await mcp.callTool({ name: "read_file", arguments: { project: p.id, path: "main.typ" } }))).toContain("agent will change");
      // write tools are not even offered to a read-only token, and calling one anyway is refused
      const names = (await mcp.listTools()).tools.map((t) => t.name);
      expect(names).toContain("read_file");
      expect(names).not.toContain("write_file");
      expect(names).not.toContain("edit_file");
      const denied = await mcp.callTool({ name: "write_file", arguments: { project: p.id, path: "main.typ", content: "= overwritten\n" } }).catch((e) => ({ isError: true, content: [{ type: "text", text: String(e) }] }));
      expect(denied.isError).toBe(true);
    } finally { await mcp.close(); }
    expect((await owner.api.get(`/api/projects/${p.id}/files/main.typ`)).body).toBe(DOC);
  });

  test("a project-scoped token cannot see other projects", async ({ newUser, newProject, server }) => {
    const owner = await newUser();
    const a = await newProject(owner, { name: uniq("scoped-a") });
    const b = await newProject(owner, { name: uniq("scoped-b"), files: { "main.typ": "secret b\n" } });
    const t = await owner.api.post("/api/account/tokens", { label: "scoped", scope: "write", projectId: a.id });
    const mcp = await connectMcp(server.url, t.body.token);
    try {
      const r = await mcp.callTool({ name: "read_file", arguments: { project: b.id, path: "main.typ" } });
      expect(r.isError).toBe(true);
      expect(toolText(r)).not.toContain("secret b");
    } finally { await mcp.close(); }
  });

  test("revoking a token locks the agent out at once; no token or a bogus token is 401", async ({ newUser, newProject, server }) => {
    const owner = await newUser();
    const p = await newProject(owner, { name: uniq("agent-revoke") });
    const created = await owner.api.post("/api/account/tokens", { label: "short-lived", scope: "write", projectId: p.id });
    const token: string = created.body.token;
    const mcp = await connectMcp(server.url, token);
    expect(toolText(await mcp.callTool({ name: "list_files", arguments: { project: p.id } }))).toContain("main.typ");
    await mcp.close();

    const rev = await owner.api.del(`/api/account/tokens/${created.body.info.id}`);
    expect(rev.status).toBe(200);

    const raw = await Api.create(server.url);
    const body = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "x", version: "1" } } };
    const headers = { accept: "application/json, text/event-stream", "content-type": "application/json" };
    const revoked = await raw.call("POST", "/mcp", { json: body, headers: { ...headers, authorization: `Bearer ${token}` } });
    expect(revoked.status).toBe(401);
    expect(revoked.body.error.code).toBe("invalid_token");
    expect(revoked.headers["www-authenticate"]).toContain("Bearer");
    expect((await raw.call("POST", "/mcp", { json: body, headers })).status).toBe(401);
    expect((await raw.call("POST", "/mcp", { json: body, headers: { ...headers, authorization: "Bearer tcp_" + "A".repeat(43) } })).status).toBe(401);
    await expect(connectMcp(server.url, token)).rejects.toThrow();
    await raw.dispose();
  });

  test("the Connect dialog creates a token for the open project and shows the setup with it", async ({ newUser, newProject, openProject }) => {
    const owner = await newUser();
    const p = await newProject(owner, { name: uniq("connect") });
    const page = await openProject(p, owner);
    await page.getByRole("button", { name: "Connect an AI agent" }).click();
    const dlg = page.getByRole("dialog", { name: "Connect an AI agent" });
    await dlg.getByRole("button", { name: /Create token and show the setup/ }).click();
    const token = await dlg.getByRole("textbox", { name: "Token" }).inputValue();
    expect(token).toMatch(/^tcp_/);
    await expect(dlg.locator("pre code").first()).toContainText(`Authorization: Bearer ${token}`);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Connect an AI agent" }).click();
    await expect(page.getByRole("dialog", { name: "Connect an AI agent" }).locator("body, *").filter({ hasText: token })).toHaveCount(0); // the secret is gone with the dialog
  });
});
