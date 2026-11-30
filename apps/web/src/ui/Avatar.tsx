import { memo } from "react";
import type { ClientIdentity } from "@typst-collab/shared";
import { AVATAR_GLYPHS } from "./avatarIcons";
import { safeIdentity } from "~/lib/identitySafe";
import { currentIdentity, useAuthorDirectory } from "~/features/authorship/directory";
import "./avatar.css";

interface AvatarProps {
  identity: Pick<ClientIdentity, "icon" | "color" | "name">;
  size?: number;
  ring?: boolean;
  title?: string;
  /** The identity already comes live (presence/awareness). Everything else is looked up in the project's author directory, so a stored colour or name follows later changes. */
  live?: boolean;
}

/** Identity avatar: animal/robot glyph on a disc in the user's colour. */
export const Avatar = memo(function Avatar({ identity: given, size = 24, ring, title, live }: AvatarProps) {
  useAuthorDirectory((s) => (live ? 0 : s.version));
  const identity = safeIdentity(live ? given : currentIdentity(given)); // the colour goes into inline CSS and SVG: never a raw string from the document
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
