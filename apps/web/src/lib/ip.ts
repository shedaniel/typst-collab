export interface ShownIp { text: string; full: string; hint?: string }

/**
 * Display form of a client address. Loopback becomes "127.0.0.1 · this device", IPv4-mapped IPv6 is unwrapped, and long
 * IPv6 addresses are shortened (the full value stays available as `full` for a tooltip).
 */
export function formatIp(ip: string | undefined, isSelf = false): ShownIp {
  if (!ip) return { text: "address unknown", full: "" };
  let a = ip.replace(/%.*$/, "").trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a);
  if (mapped) a = mapped[1]!;
  if (a === "::1" || a === "127.0.0.1" || a === "localhost" || /^127\./.test(a)) {
    return { text: "127.0.0.1", full: ip, hint: isSelf ? "this device (you)" : "this device" };
  }
  const short = a.includes(":") && a.length > 22 ? `${a.slice(0, 9)}…${a.slice(-6)}` : a;
  return { text: short, full: ip, hint: isSelf ? "you" : undefined };
}

export const ipLabel = (ip: string | undefined, isSelf = false) => { const s = formatIp(ip, isSelf); return s.hint ? `${s.text} · ${s.hint}` : s.text; };
