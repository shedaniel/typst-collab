import { memo } from "react";
import type { ClientIdentity } from "@typst-collab/shared";
import { AVATAR_GLYPHS } from "./avatarIcons";
import "./avatar.css";

interface AvatarProps {
  identity: Pick<ClientIdentity, "icon" | "color" | "name">;
  size?: number;
  ring?: boolean;
  title?: string;
}

/** Identity avatar: animal/robot glyph on a disc in the user's colour. */
export const Avatar = memo(function Avatar({ identity, size = 24, ring, title }: AvatarProps) {
  const glyph = AVATAR_GLYPHS[identity.icon] ?? AVATAR_GLYPHS.otter;
  return (
    <svg
      className={`avatar${ring ? " avatar--ring" : ""}`}
      width={size}
      height={size}
      viewBox="0 0 32 32"
      role="img"
      aria-label={title ?? identity.name}
      style={{ ["--avatar-color" as string]: identity.color }}
    >
      <circle cx="16" cy="16" r="16" fill={identity.color} />
      <g>{glyph}</g>
    </svg>
  );
});
