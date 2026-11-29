/** Opaque bearer tokens: 32 random bytes, base64url. Only the SHA-256 hash is ever stored. */
export function newToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
}

export function hashToken(token: string): string {
  return new Bun.CryptoHasher("sha256").update(token).digest("hex");
}

export function newId(bytes = 9): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url").replace(/[-_]/g, "x").toLowerCase();
}

/** Human-typeable temporary password (CLI reset): 4 groups of 4 from an unambiguous alphabet, ~77 bits. */
export function temporaryPassword(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]!);
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join("")).join("-");
}
