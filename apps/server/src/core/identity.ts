import { AGENT_ICON, AVATAR_ICONS, type ClientIdentity } from "@typst-collab/shared";

const IP_RE = /^[0-9a-fA-F:.]{2,45}$/;
const clean = (ip: string | null | undefined) => {
  const v = ip?.trim().replace(/^::ffff:/, "");
  return v && IP_RE.test(v) ? v : undefined;
};

/** Client IP: first X-Forwarded-For hop, then X-Real-IP, then the socket address. */
export function ipFromRequest(req: Request, server?: unknown): string | undefined {
  const sock = (server as { requestIP?: (r: Request) => { address: string } | null } | undefined)?.requestIP?.(req)?.address;
  return clean(req.headers.get("x-forwarded-for")?.split(",")[0]) ?? clean(req.headers.get("x-real-ip")) ?? clean(sock);
}

const decode = (v: string | null) => {
  if (!v) return null;
  try { return decodeURIComponent(v); } catch { return v; }
};

/** Identity from X-Collab-Name/Icon/Color (URL-encoded) + IP. Everything is sanitised; falls back to a neutral guest. */
export function identityFromRequest(req: Request, server?: unknown): ClientIdentity {
  // eslint-disable-next-line no-control-regex
  const name = decode(req.headers.get("x-collab-name"))?.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 40);
  const icon = decode(req.headers.get("x-collab-icon"))?.trim();
  const color = decode(req.headers.get("x-collab-color"))?.trim();
  return {
    name: name || "Anonymous",
    icon: icon && ((AVATAR_ICONS as readonly string[]).includes(icon) || icon === AGENT_ICON) ? icon : "owl",
    color: color && /^#[0-9a-f]{6}$/i.test(color) ? color : "#6b7280",
    ip: ipFromRequest(req, server),
    kind: "human",
  };
}
