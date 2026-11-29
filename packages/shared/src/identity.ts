import type { ClientIdentity } from "./types";

/** Icon keys the web app knows how to render (animal / object avatars). Keep in sync with the web icon set. */
export const AVATAR_ICONS = [
  "otter", "fox", "owl", "panda", "koala", "penguin", "frog", "cat", "dog", "rabbit", "tiger", "whale",
  "dolphin", "octopus", "bee", "butterfly", "turtle", "hedgehog", "deer", "lion", "bear", "crab", "duck", "llama",
] as const;
export type AvatarIcon = (typeof AVATAR_ICONS)[number];

export const AGENT_ICON = "robot";

export const IDENTITY_COLORS = [
  "#7c3aed", "#2563eb", "#0891b2", "#059669", "#65a30d", "#d97706", "#dc2626", "#db2777", "#9333ea", "#0d9488", "#ea580c", "#4f46e5",
];

const ADJECTIVES = ["Swift", "Quiet", "Brave", "Clever", "Cosmic", "Gentle", "Lucky", "Mellow", "Nimble", "Plucky", "Rapid", "Sunny", "Witty", "Zesty", "Amber", "Crisp", "Dapper", "Eager", "Fuzzy", "Jolly"];

const pick = <T,>(arr: readonly T[], rnd: () => number) => arr[Math.floor(rnd() * arr.length)]!;
const title = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** Random human identity. `taken` = names already in use; result avoids them when possible. */
export function randomIdentity(taken: Iterable<string> = [], rnd: () => number = Math.random): ClientIdentity {
  const used = new Set(taken);
  let name = "";
  let icon = pick(AVATAR_ICONS, rnd);
  for (let i = 0; i < 50; i++) {
    icon = pick(AVATAR_ICONS, rnd);
    name = `${pick(ADJECTIVES, rnd)} ${title(icon)}`;
    if (!used.has(name)) break;
  }
  if (used.has(name)) name = `${name} ${Math.floor(rnd() * 900 + 100)}`;
  return { name, icon, color: pick(IDENTITY_COLORS, rnd), kind: "human" };
}
