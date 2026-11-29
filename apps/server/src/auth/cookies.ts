export const COOKIE_PLAIN = "tc_session";
export const COOKIE_HOST = "__Host-tc_session";

/** The session token from a `Cookie` header (the `__Host-` cookie wins when both are present). */
export function readSessionCookie(header: string | null | undefined): string | null {
  if (!header) return null;
  let plain: string | null = null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (name === COOKIE_HOST && value) return value;
    if (name === COOKIE_PLAIN && value) plain = value;
  }
  return plain;
}

export function hasSessionCookie(header: string | null | undefined): boolean {
  return readSessionCookie(header) !== null;
}

/** `Set-Cookie` values: HttpOnly, SameSite=Lax, Path=/, `__Host-` prefix + Secure over https. */
export function sessionCookie(token: string, secure: boolean, maxAgeSec: number): string {
  return `${secure ? COOKIE_HOST : COOKIE_PLAIN}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? "; Secure" : ""}`;
}

/** Expire both cookie names (a client may still hold the other variant). */
export function clearCookies(secure: boolean): string[] {
  return [
    `${COOKIE_PLAIN}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
    ...(secure ? [`${COOKIE_HOST}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`] : []),
  ];
}
