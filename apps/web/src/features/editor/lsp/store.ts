import { create } from "zustand";
import type { LSPClient } from "@codemirror/lsp-client";

export type LspStatus = "idle" | "connecting" | "ready" | "reconnecting" | "unavailable";

export interface OutlineItem {
  name: string;
  kind: "heading" | "function" | "variable" | "label" | "other";
  detail?: string;
  /** 1-based */
  line: number;
  column: number;
  depth: number;
}

export interface ReferenceHit { path: string; line: number; column: number; text: string }

export interface QuickFixItem { title: string; apply(): void }

interface LspState {
  status: LspStatus;
  /** The server refused another language-server session for this account (close code 4429). */
  capped: boolean;
  /** Close code 1013: the server as a whole has no language-server slot left (retry shortly). */
  busy: boolean;
  /** Try the language server again now. */
  retry: (() => void) | null;
  client: LSPClient | null;
  serverName: string | null;
  outline: OutlineItem[];
  outlineSource: "lsp" | "syntax" | null;
  references: { query: string; hits: ReferenceHit[] } | null;
  quickFixes: { x: number; y: number; items: QuickFixItem[] } | null;
  set(p: Partial<Omit<LspState, "set">>): void;
}

export const useLsp = create<LspState>((set) => ({
  status: "idle", capped: false, busy: false, retry: null, client: null, serverName: null, outline: [], outlineSource: null, references: null, quickFixes: null,
  set: (p) => set(p),
}));
