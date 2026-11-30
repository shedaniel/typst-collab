import { AGENT_ICON, IDENTITY_COLORS, type ClientIdentity } from "@typst-collab/shared";

function hash(s: string): number {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return h;
}

const strip = (label: string) => label.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").replace(/\s*\(agent\)\s*$/i, "").trim();

/** Validate a token label (the agent's display name): 1-40 characters, no control characters. Returns null when invalid. */
export function cleanTokenLabel(raw: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  const t = raw.replace(/\s+/g, " ").trim();
  return !t || [...t].length > 40 ? null : t;
}

/**
 * The identity of an agent that works for an account (`accounts` mode): name from the token label (never from headers), author id
 * `agent:<ownerId>:<name>` so two accounts' same-named agents are different authors, the owner recorded for the UI ("claude-code (agent) -
 * alice"). Without a label (a browser session used for debugging) the agent is called after the account.
 */
export function accountAgentIdentity(owner: { id: string; displayName: string }, label: string | null, ip?: string): ClientIdentity {
  const base = strip(label ?? "") || strip(owner.displayName) || "agent";
  const name = `${base} (agent)`;
  return {
    name, icon: AGENT_ICON, color: IDENTITY_COLORS[hash(`${owner.id}\0${base.toLowerCase()}`) % IDENTITY_COLORS.length]!, kind: "agent",
    userId: owner.id, ownerId: owner.id, ownerName: owner.displayName, authorId: `agent:${owner.id}:${base.toLowerCase()}`, ...(ip ? { ip } : {}),
  };
}
