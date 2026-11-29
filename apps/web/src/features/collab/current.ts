import type { CollabSession } from "./session";

/** The session of the workspace currently on screen, for code that lives outside React (LSP edits, palette). */
let current: CollabSession | null = null;
export const currentSession = { get: () => current, set: (s: CollabSession | null) => { current = s; } };
