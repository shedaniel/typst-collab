import { describe, expect, it } from "vitest";
import { DEFAULT_EXPIRY, buildNewLink, editorAllowed, emptyLinkForm, expiryLabel, linkAbilities, parseMaxUses, spanLabel, usageLabel } from "./share";

const H = 3_600_000, D = 24 * H;
const link = (o: Record<string, unknown> = {}) => ({ expiresAt: null, status: "active" as const, revokedAt: null, useCount: 0, maxUses: null, activeGuests: 0, role: "viewer" as const, requireAccount: false, allowClone: false, ...o });

describe("creating a link", () => {
  it("always sends the expiry explicitly: the server's silent default is seven days, and `never` must be asked for by name", () => {
    expect(buildNewLink(emptyLinkForm())).toEqual({ role: "viewer", expires: "7d", requireAccount: false, allowClone: false });
    expect(buildNewLink({ ...emptyLinkForm(), expires: "never" })?.expires).toBe("never");
    expect(DEFAULT_EXPIRY).toBe("7d");
  });
  it("trims the label, omits empty optional fields and carries the limits", () => {
    const body = buildNewLink({ role: "editor", expires: "1h", label: "  Reviewers  ", requireAccount: true, allowClone: true, maxUses: " 25 " });
    expect(body).toEqual({ role: "editor", expires: "1h", label: "Reviewers", requireAccount: true, allowClone: true, maxUses: 25 });
    expect(buildNewLink({ ...emptyLinkForm(), label: "   " })).not.toHaveProperty("label");
    expect(buildNewLink(emptyLinkForm())).not.toHaveProperty("maxUses");
  });
  it("a bad use limit blocks the request", () => {
    for (const bad of ["0", "-3", "1.5", "abc", "100001"]) expect(buildNewLink({ ...emptyLinkForm(), maxUses: bad })).toBeNull();
    expect(parseMaxUses("")).toEqual({ ok: true, value: null });
    expect(parseMaxUses("100000")).toEqual({ ok: true, value: 100000 });
  });
  it("an editor link for anonymous guests can be switched off by the administrator; sign-in makes it fine again", () => {
    expect(editorAllowed({ guestEditLinks: false }, false)).toBe(false);
    expect(editorAllowed({ guestEditLinks: false }, true)).toBe(true);
    expect(editorAllowed({ guestEditLinks: true }, false)).toBe(true);
    expect(editorAllowed(null, false)).toBe(true);
  });
});

describe("how a link reads in the list", () => {
  it("spans are said the way people say them", () => {
    expect(spanLabel(20 * 60_000)).toBe("20 minutes");
    expect(spanLabel(H)).toBe("1 hour");
    expect(spanLabel(5 * H)).toBe("5 hours");
    expect(spanLabel(3 * D)).toBe("3 days");
    expect(spanLabel(90 * D)).toBe("3 months");
    expect(spanLabel(1000)).toBe("1 minute");
  });
  it("expiry: never, soon, past, revoked, used up", () => {
    const now = 1_000_000_000;
    expect(expiryLabel(link(), now)).toBe("Never expires");
    expect(expiryLabel(link({ expiresAt: now + 6 * D }), now)).toBe("Expires in 6 days");
    expect(expiryLabel(link({ expiresAt: now - 2 * H, status: "expired" }), now)).toBe("Expired 2 hours ago");
    expect(expiryLabel(link({ status: "revoked", revokedAt: now - 3 * D }), now)).toBe("Revoked 3 days ago");
    expect(expiryLabel(link({ status: "revoked" }), now)).toBe("Revoked");
    expect(expiryLabel(link({ status: "exhausted" }), now)).toBe("All uses taken");
  });
  it("usage counts uses, limits and the people in the project right now", () => {
    expect(usageLabel(link({ useCount: 1 }))).toBe("1 use");
    expect(usageLabel(link({ useCount: 3, maxUses: 10, activeGuests: 2 }))).toBe("3 of 10 uses · 2 here now");
    expect(usageLabel(link({ useCount: 3, activeGuests: 2, status: "revoked" }))).toBe("3 uses");
  });
  it("abilities mention sign-in and copying", () => {
    expect(linkAbilities(link())).toBe("No account needed");
    expect(linkAbilities(link({ requireAccount: true, allowClone: true }))).toBe("Sign-in required · can copy to own account");
  });
});
