import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Settings } from "./settings";

/** What a signed link may fetch. `pdf` = `GET /api/projects/:id/export.pdf`, `png` = `GET /api/projects/:id/pages/<n>.png`. Nothing else. */
export type ExportPurpose = "pdf" | "png";

export const EXPORT_LINK_TTL_MS = 10 * 60 * 1000;
const SETTING = "export_link_secret";

/** The query parameters each purpose reads (everything the handler looks at is signed, so a link cannot be altered into another export). */
const SIGNED_PARAMS: Record<ExportPurpose, readonly string[]> = {
  pdf: ["main", "standard", "tagged", "pages"],
  png: ["main", "ppi"],
};

export type ExportLinkCheck = { ok: true; expiresAt: number } | { ok: false; reason: "missing" | "malformed" | "expired" | "invalid" };

/**
 * Short-lived download links for MCP agents. An API token only works on `/mcp`, never on the REST API, so `export_pdf` could only return a link
 * that needs a browser session. A signed link needs nothing: `?exp=<unix seconds>&sig=<HMAC-SHA256>` over (project, purpose, file, expiry, options)
 * with a server secret persisted in `settings` (generated on first use, kept across restarts; replacing the row revokes every outstanding link).
 * A link is bound to ONE project and ONE purpose and expires after 10 minutes; it is not tied to the account that created it (the creation is
 * audited), and it stays valid until it expires even when that token is revoked meanwhile.
 */
export class ExportLinks {
  private cached: Buffer | null = null;
  constructor(private settings: Settings, private now: () => number) {}

  private secret(): Buffer {
    const stored = this.settings.get<string>(SETTING);
    if (typeof stored === "string" && stored.length >= 40) { this.cached = Buffer.from(stored, "base64"); return this.cached; } // always read through: an admin may rotate it
    const fresh = randomBytes(32);
    this.settings.set(SETTING, fresh.toString("base64"));
    return fresh;
  }

  private mac(projectId: string, purpose: ExportPurpose, file: string, exp: number, params: URLSearchParams): string {
    const opts = SIGNED_PARAMS[purpose].map((k) => `${k}=${params.get(k) ?? ""}`).join("&");
    return createHmac("sha256", this.secret()).update(["v1", projectId, purpose, file, String(exp), opts].join("\n")).digest("base64url");
  }

  /** `file`: the page file for `png` (`3.png`), "" for `pdf`. `params`: the export options (only the signed ones are kept). */
  sign(projectId: string, purpose: ExportPurpose, file: string, params: URLSearchParams, ttlMs = EXPORT_LINK_TTL_MS): { query: string; expiresAt: number } {
    const expiresAt = Math.floor((this.now() + ttlMs) / 1000) * 1000;
    const q = new URLSearchParams();
    for (const k of SIGNED_PARAMS[purpose]) { const v = params.get(k); if (v !== null && v !== "") q.set(k, v); }
    const exp = expiresAt / 1000;
    q.set("exp", String(exp));
    q.set("sig", this.mac(projectId, purpose, file, exp, q));
    return { query: q.toString(), expiresAt };
  }

  verify(projectId: string, purpose: ExportPurpose, file: string, params: URLSearchParams): ExportLinkCheck {
    const sig = params.get("sig"), expRaw = params.get("exp");
    if (!sig || !expRaw) return { ok: false, reason: "missing" };
    if (!/^\d{9,12}$/.test(expRaw) || !/^[A-Za-z0-9_-]{43}$/.test(sig)) return { ok: false, reason: "malformed" };
    const exp = Number(expRaw);
    const want = Buffer.from(this.mac(projectId, purpose, file, exp, params));
    const got = Buffer.from(sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: "invalid" }; // tampered with, other project/purpose, or signed with another secret
    if (exp * 1000 <= this.now()) return { ok: false, reason: "expired" };
    return { ok: true, expiresAt: exp * 1000 };
  }
}
