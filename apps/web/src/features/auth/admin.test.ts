import { describe, expect, it } from "vitest";
import type { AuditEntryInfo } from "@typst-collab/shared";
import { describeAudit, rangeBounds, targetText } from "./audit";
import { parseLimits, quotaModeOf, quotaValue, LIMIT_FIELDS } from "./quota";
import { rangeText } from "./AdminProjects";
import { buildNewToken, emptyTokenForm, snippet, tokenLine, TOKEN_PLACEHOLDER } from "./tokens";

const entry = (o: Partial<AuditEntryInfo>): AuditEntryInfo => ({ id: 1, at: 1000, kind: "x", actor: { id: "u1", username: "ada", displayName: "Ada" }, actorIp: null, target: null, detail: null, ...o });

describe("audit sentences", () => {
  it("reads accounts, quotas, settings, transfers and limit refusals as people would say them", () => {
    expect(describeAudit(entry({ kind: "user_create", target: "bob", detail: { via: "invite" } })).text).toBe("Ada created the account bob (via invite)");
    expect(describeAudit(entry({ kind: "user_update", target: "bob", detail: { storageQuotaMb: 5, maxProjects: 0 } })).text).toBe("Ada changed bob: storage limit 5 MB and project limit unlimited");
    expect(describeAudit(entry({ kind: "user_update", target: "bob", detail: { storageQuotaMb: null } })).text).toMatch(/storage limit default/);
    expect(describeAudit(entry({ kind: "settings_update", detail: { maxFilesPerProject: { from: 500, to: 100 }, registration: { from: "closed", to: "invite" } } })).text).toBe("Ada changed settings: files per project 500 → 100; registration closed → invite");
    expect(describeAudit(entry({ kind: "project_transfer", target: "p1", detail: { from: "u1", to: "u2" } }), (id: string) => ({ u1: "Ada", u2: "Bob" } as Record<string, string>)[id] ?? null).text).toBe("Ada transferred p1 to Bob from Ada");
    const hits = describeAudit(entry({ kind: "limit_hits", actor: null, detail: { hits: [{ kind: "quota", owner: "u1", count: 3 }, { kind: "file_limit", owner: "u1", count: 1 }] } }));
    expect(hits).toEqual({ tone: "warn", text: "4 requests refused by limits: storage ×3 and file limit ×1" });
  });
  it("tones: failures and lockouts stand out, ordinary things do not", () => {
    expect(describeAudit(entry({ kind: "lockout", target: "ada", detail: { seconds: 60 } })).tone).toBe("danger");
    expect(describeAudit(entry({ kind: "login_fail", target: "ada", detail: { reason: "bad_password" } })).text).toBe("Failed sign-in for ada (bad password)");
    expect(describeAudit(entry({ kind: "login_ok" })).tone).toBe("info");
  });
  it("an unknown kind still shows, in words", () => expect(describeAudit(entry({ kind: "some_new_thing", target: "t" })).text).toBe("Ada: some new thing t"));
  it("without an actor it is the server", () => expect(describeAudit(entry({ kind: "logout", actor: null })).text).toBe("The server signed out"));
  it("time ranges become the server's `since` (inclusive) and `until` (exclusive); custom bounds come from the date fields", () => {
    const now = 10_000_000;
    expect(rangeBounds("all", { from: "", to: "" }, now)).toEqual({});
    expect(rangeBounds("1h", { from: "", to: "" }, now)).toEqual({ since: now - 3_600_000 });
    expect(rangeBounds("30d", { from: "", to: "" }, now)).toEqual({ since: now - 30 * 86_400_000 });
    const c = rangeBounds("custom", { from: "2026-03-01T10:00", to: "2026-03-02T10:00" });
    expect(c.since).toBe(new Date("2026-03-01T10:00").getTime()); expect(c.until).toBe(new Date("2026-03-02T10:00").getTime());
    expect(rangeBounds("custom", { from: "", to: "" })).toEqual({}); expect(rangeBounds("custom", { from: "nonsense", to: "" })).toEqual({});
  });
  it("entries read by name when the server resolved it, and say so when the project or account is gone", () => {
    expect(describeAudit(entry({ kind: "version_delete", target: "p1", targetKind: "project", projectName: "Thesis", detail: { freedBytes: 5_242_880 } })).text).toBe("Ada deleted a version of “Thesis”, freeing 5 MB");
    expect(describeAudit(entry({ kind: "version_prune", target: "p1", targetKind: "project", projectName: null, detail: { removed: 12, freedBytes: 0 } })).text).toBe("Ada pruned old versions of a deleted project (p1): 12 removed");
    expect(describeAudit(entry({ kind: "export_link", target: "p1", targetKind: "project", projectName: "Thesis", detail: { purpose: "pdf", via: "token" } })).text).toBe("Ada made a signed PDF link for “Thesis” through an agent token");
    expect(targetText(entry({ kind: "user_update", target: "bob", targetKind: "user", targetUser: { id: "u2", username: "bob", displayName: "Bob B" } }))).toBe("Bob B (@bob)");
    expect(targetText(entry({ kind: "user_delete", target: "bob", targetKind: "user", targetUser: null }))).toBe("bob (deleted)");
    expect(describeAudit(entry({ kind: "project_transfer", target: "p1", targetKind: "project", projectName: "Thesis", detail: { from: "u1", to: "u2" } }), (id: string) => ({ u1: "Ada", u2: "Bob" } as Record<string, string>)[id] ?? null).text).toBe("Ada transferred “Thesis” to Bob from Ada");
  });
});

describe("quota overrides keep null and 0 apart", () => {
  it("modes: null follows the instance, 0 is unlimited, a number is custom", () => {
    expect(quotaModeOf(null)).toBe("default"); expect(quotaModeOf(undefined)).toBe("default"); expect(quotaModeOf(0)).toBe("unlimited"); expect(quotaModeOf(250)).toBe("custom");
    expect(quotaValue("default", "ignored", "Storage")).toEqual({ ok: true, value: null });
    expect(quotaValue("unlimited", "", "Storage")).toEqual({ ok: true, value: 0 });
    expect(quotaValue("custom", " 250 ", "Storage")).toEqual({ ok: true, value: 250 });
  });
  it("a custom value must be a whole number of at least 1 (0 is spelled 'unlimited')", () => {
    for (const bad of ["", "0", "-1", "1.5", "abc"]) expect(quotaValue("custom", bad, "Storage").ok).toBe(false);
    expect(quotaValue("custom", "999999999", "Storage").ok).toBe(false);
  });
});

describe("the nine instance limits", () => {
  const current = Object.fromEntries(LIMIT_FIELDS.flatMap((g) => g.fields.map((f) => [f.key, f.def])));
  const form = () => Object.fromEntries(Object.entries(current).map(([k, v]) => [k, String(v)]));
  it("there are nine, with units and the documented defaults", () => {
    const all = LIMIT_FIELDS.flatMap((g) => g.fields);
    expect(all).toHaveLength(9);
    expect(Object.fromEntries(all.map((f) => [f.key, f.def]))).toMatchObject({ defaultUserStorageMb: 1024, maxUploadMb: 100, maxFilesPerProject: 500, maxDocMb: 64, maxCompilesPerUser: 2, maxLspPerUser: 4, maxWsPerIp: 40 });
  });
  it("only changed values are sent; 0 is accepted (unlimited)", () => {
    expect(parseLimits(form(), current)).toEqual({ patch: {}, errors: {} });
    expect(parseLimits({ ...form(), maxFilesPerProject: "0", maxUploadMb: "50" }, current).patch).toEqual({ maxFilesPerProject: 0, maxUploadMb: 50 });
  });
  it("non-numbers, negatives and decimals are refused per field", () => {
    const r = parseLimits({ ...form(), maxFilesPerProject: "abc", maxDocMb: "-2", maxWsPerIp: "1.5", maxLspPerUser: "" }, current);
    expect(Object.keys(r.errors).sort()).toEqual(["maxDocMb", "maxFilesPerProject", "maxLspPerUser", "maxWsPerIp"]);
  });
});

describe("admin projects paging text", () => {
  it("says which rows are shown", () => { expect(rangeText(0, 25, 132)).toBe("Showing 1 to 25 of 132"); expect(rangeText(125, 7, 132)).toBe("Showing 126 to 132 of 132"); expect(rangeText(0, 0, 0)).toBe("No projects"); });
});

describe("agent tokens: request shaping and snippets", () => {
  it("shapes the request: trimmed name, scope, one project or all, expiry in days (null = never)", () => {
    expect(buildNewToken({ ...emptyTokenForm("  claude-code "), projectId: "p1" })).toEqual({ ok: true, body: { label: "claude-code", scope: "write", projectId: "p1", expiresInDays: 30 } });
    expect(buildNewToken({ label: "reader", scope: "read", projectId: "", expires: "never" })).toEqual({ ok: true, body: { label: "reader", scope: "read", projectId: null, expiresInDays: null } });
    expect(buildNewToken({ label: "x", scope: "write", projectId: "", expires: "7" })).toMatchObject({ body: { expiresInDays: 7 } });
  });
  it("a name is required, at most 40 characters, without control characters", () => {
    expect(buildNewToken({ ...emptyTokenForm(""), label: "  " }).ok).toBe(false);
    expect(buildNewToken({ ...emptyTokenForm("x".repeat(41)) }).ok).toBe(false);
    expect(buildNewToken({ ...emptyTokenForm("bad\u0007name") }).ok).toBe(false);
  });
  it("accounts mode: the real token goes into an Authorization header for every client", () => {
    const url = "https://collab.example/mcp"; const t = "tcp_SECRET";
    expect(snippet("claude-code", url, t, true).code).toBe(`claude mcp add --transport http typst-collab ${url} --header "Authorization: Bearer ${t}"`);
    expect(JSON.parse(snippet("cursor", url, t, true).code)).toEqual({ mcpServers: { "typst-collab": { url, headers: { Authorization: `Bearer ${t}` } } } });
    const desktop = JSON.parse(snippet("claude-desktop", url, t, true).code).mcpServers["typst-collab"];
    expect(desktop.args).toEqual(["-y", "mcp-remote", url, "--header", "Authorization:${AUTH_HEADER}"]); expect(desktop.env).toEqual({ AUTH_HEADER: `Bearer ${t}` });
    expect(snippet("generic", url, t, true).code).toMatch(/Authorization: Bearer tcp_SECRET/);
  });
  it("before a token exists the placeholder stands in", () => expect(snippet("claude-code", "http://x/mcp", null, true).code).toContain(`Bearer ${TOKEN_PLACEHOLDER}`));
  it("none mode: exactly the setup the app always showed, with no header", () => {
    const url = "http://localhost:3000/mcp";
    expect(snippet("claude-code", url, null, false).code).toBe(`claude mcp add --transport http typst-collab ${url}`);
    expect(JSON.parse(snippet("claude-desktop", url, null, false).code)).toEqual({ mcpServers: { "typst-collab": { command: "npx", args: ["-y", "mcp-remote", url, "--allow-http"] } } });
    expect(JSON.parse(snippet("cursor", url, null, false).code)).toEqual({ mcpServers: { "typst-collab": { url } } });
    expect(snippet("generic", url, null, false).code).toBe(`Endpoint:   ${url}\nTransport:  Streamable HTTP (stateless)\nAuth:       none`);
  });
  it("a token card says whether it was used and when it ends", () => {
    const now = 1_000_000_000_000; const day = 86_400_000;
    expect(tokenLine({ status: "active", createdAt: now, expiresAt: now + 30 * day, lastUsedAt: null, revokedAt: null }, now)).toMatch(/never used, expires next month/);
    expect(tokenLine({ status: "active", createdAt: now, expiresAt: null, lastUsedAt: now - 3_600_000, revokedAt: null }, now)).toMatch(/used 1 hour ago, never expires/);
    expect(tokenLine({ status: "revoked", createdAt: now, expiresAt: null, lastUsedAt: null, revokedAt: now - 2 * day }, now)).toMatch(/^Revoked/);
  });
});
