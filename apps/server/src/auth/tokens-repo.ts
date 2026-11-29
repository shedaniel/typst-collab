import type { Database } from "bun:sqlite";
import type { TokenScope } from "@typst-collab/shared";
import { hashToken, newId } from "./tokens";

export const TOKEN_PREFIX = "tcp_";
const TOUCH_EVERY_MS = 60_000;

export interface TokenRow {
  id: string; user_id: string; token_hash: string; label: string; scope: TokenScope; project_id: string | null;
  created_at: number; last_used_at: number | null; revoked_at: number | null; expires_at: number | null; last_used_ip: string | null;
}

/** A new API token: `tcp_` + 32 random bytes, base64url (47 characters). */
export function newApiToken(): string {
  return `${TOKEN_PREFIX}${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")}`;
}

/** `api_tokens` table. Only the SHA-256 of a token is ever stored. */
export class TokensRepo {
  constructor(private db: Database, private now: () => number) {}

  create(i: { userId: string; label: string; scope: TokenScope; projectId: string | null; expiresAt: number | null }): { row: TokenRow; token: string } {
    const token = newApiToken();
    const id = newId();
    this.db.query("INSERT INTO api_tokens (id, user_id, token_hash, label, scope, project_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, i.userId, hashToken(token), i.label, i.scope, i.projectId, this.now(), i.expiresAt);
    return { row: this.byId(id)!, token };
  }

  byId = (id: string) => this.db.query<TokenRow, [string]>("SELECT * FROM api_tokens WHERE id = ?").get(id);
  byToken = (token: string) => this.db.query<TokenRow, [string]>("SELECT * FROM api_tokens WHERE token_hash = ?").get(hashToken(token));
  list = (userId: string) => this.db.query<TokenRow, [string]>("SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC, rowid DESC").all(userId);
  listAll = (userId?: string) => (userId ? this.list(userId) : this.db.query<TokenRow, []>("SELECT * FROM api_tokens ORDER BY created_at DESC, rowid DESC").all());

  /** Active (neither revoked nor expired) tokens of an account. */
  activeCount(userId: string): number {
    return this.db.query<{ n: number }, [string, number]>("SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)").get(userId, this.now())!.n;
  }

  status(r: TokenRow): "active" | "expired" | "revoked" {
    return r.revoked_at ? "revoked" : r.expires_at !== null && r.expires_at <= this.now() ? "expired" : "active";
  }

  setLabel(id: string, label: string) { this.db.query("UPDATE api_tokens SET label = ? WHERE id = ?").run(label, id); }
  revoke(id: string) { this.db.query("UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(this.now(), id); }
  remove(id: string) { this.db.query("DELETE FROM api_tokens WHERE id = ?").run(id); }
  revokeAllOf(userId: string): number { return this.db.query("UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(this.now(), userId).changes; }

  /** Record a use at most once per minute. `first` is true for the very first use of the token. */
  touch(r: TokenRow, ip: string | undefined): { first: boolean } {
    const now = this.now();
    const first = r.last_used_at === null;
    if (!first && now - r.last_used_at! < TOUCH_EVERY_MS) return { first: false };
    this.db.query("UPDATE api_tokens SET last_used_at = ?, last_used_ip = ? WHERE id = ?").run(now, ip ?? null, r.id);
    r.last_used_at = now;
    return { first };
  }
}
