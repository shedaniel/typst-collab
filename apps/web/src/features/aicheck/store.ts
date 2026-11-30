import { create } from "zustand";
import { ApiError, api, apiJson, apiSend, type ServerConfig } from "~/lib/api";
import { canEditNow } from "~/features/auth/access";
import { PHONE_QUERY } from "~/lib/useMedia";
import type { Prepared } from "./prepare";

export type AiDetectInfo = NonNullable<ServerConfig["aiDetect"]>;

/** What the server answers (`POST /api/projects/:id/ai-check`). */
export interface DetectResult {
  provider: string;
  aiPercent: number;
  verdict: "human" | "mixed" | "ai";
  words: number;
  aiWords: number;
  flaggedSentences: string[];
  feedback?: string;
  checkedChars: number;
  at: string;
}

export interface CheckError { message: string; code: string; retryAfterSec?: number }

export interface FileCheck {
  status: "running" | "done" | "error";
  result?: DetectResult;
  error?: CheckError;
  /** The text that was checked (kept to tell whether the file changed since) and what part of the file it was. */
  checked?: { text: string; scope: "file" | "selection"; truncated: boolean; /** source range of a selection (null: the whole file) */ range: { from: number; to: number } | null };
}

interface AiCheckState {
  /** `undefined` until `/api/config` answered; `null` when the server has no such feature. */
  info: AiDetectInfo | null | undefined;
  open: boolean;
  /** Last check per file, this session only: `projectId\u0000path`. Nothing is stored anywhere. */
  checks: Record<string, FileCheck>;
  /** Shade the flagged sentences in the editor. */
  highlight: boolean;
  setOpen(open: boolean): void;
  setCheck(key: string, c: FileCheck | null): void;
  setHighlight(on: boolean): void;
}

export const useAiCheck = create<AiCheckState>((set) => ({
  info: undefined,
  open: false,
  checks: {},
  highlight: true,
  setOpen: (open) => set({ open }),
  setCheck: (key, c) => set((s) => {
    const checks = { ...s.checks };
    if (c) checks[key] = c; else delete checks[key];
    return { checks };
  }),
  setHighlight: (highlight) => set({ highlight }),
}));

export const checkKey = (projectId: string, path: string) => `${projectId}\u0000${path}`;

let loading: Promise<void> | null = null;
/** Ask the server once whether AI check is available (and its limits). */
export function loadAiConfig(): Promise<void> {
  return (loading ??= api.config().then(
    (c) => useAiCheck.setState({ info: c.aiDetect?.enabled ? c.aiDetect : null }),
    () => { loading = null; /* try again next time */ },
  ));
}

/** Palette / menus: is the feature on, and may this person use it? */
export const aiCheckAvailableNow = () => !!useAiCheck.getState().info && canEditNow();

/** Run one check. The text is what `prepareText` produced: never anything else. */
export async function runCheck(projectId: string, text: string, signal: AbortSignal): Promise<{ result: DetectResult } | { error: CheckError }> {
  try {
    return { result: await apiJson<DetectResult>(`/api/projects/${projectId}/ai-check`, { ...apiSend("POST", { provider: useAiCheck.getState().info?.provider, text }), signal }) };
  } catch (e) {
    return { error: toCheckError(e) };
  }
}

export function toCheckError(e: unknown): CheckError {
  if (e instanceof ApiError) {
    const wait = (e.details as { retryAfterSec?: number } | undefined)?.retryAfterSec;
    return { code: e.code, message: e.message, ...(typeof wait === "number" ? { retryAfterSec: wait } : {}) };
  }
  if ((e as { name?: string })?.name === "AbortError") return { code: "cancelled", message: "Cancelled" };
  return { code: "unknown", message: "Something went wrong while checking. Try again." };
}

/* ------------------------------------------------------------------------------------------ consent */

const CONSENT_KEY = "typst-collab:aicheck-consent";
/** The text leaves this server: the first check in a browser asks once. */
export function hasConsent(provider: string): boolean {
  try { return localStorage.getItem(`${CONSENT_KEY}:${provider}`) === "1"; } catch { return false; }
}
export function giveConsent(provider: string) {
  try { localStorage.setItem(`${CONSENT_KEY}:${provider}`, "1"); } catch { /* private window: asked again next time */ }
}

/* ------------------------------------------------------------------------------------------ running a check */

export const SHEET_SETTLE_MS = 350;
export const isPhone = () => typeof matchMedia === "function" && matchMedia(PHONE_QUERY).matches;
/** Run `fn` once a sheet that was just closed has finished its history step (at once when sheets are not in use). */
export const afterSheet = (fn: () => void) => { if (isPhone()) setTimeout(fn, SHEET_SETTLE_MS); else fn(); };

const controllers = new Map<string, AbortController>();
/** Waiting for the person to accept that the text leaves this server (first use in this browser). */
export interface ConsentRequest { projectId: string; prepared: Prepared; truncated: boolean }
export const useConsent = create<{ request: ConsentRequest | null }>(() => ({ request: null }));

/** Check `prepared` (what `prepareText` / `firstChunk` made). Asks for consent first if this browser has not given it. */
export async function startCheck(projectId: string, prepared: Prepared, truncated: boolean): Promise<void> {
  const info = useAiCheck.getState().info;
  if (!info) return;
  if (!hasConsent(info.provider)) {
    // on a phone the panel is a sheet and so is the dialog: closing one and opening the next in the same breath lets the first one's
    // history step close the second, so the panel closes first and the dialog follows once that has settled
    if (isPhone()) { useAiCheck.getState().setOpen(false); setTimeout(() => useConsent.setState({ request: { projectId, prepared, truncated } }), SHEET_SETTLE_MS); }
    else useConsent.setState({ request: { projectId, prepared, truncated } });
    return;
  }
  const key = checkKey(projectId, prepared.path);
  controllers.get(key)?.abort();
  const ac = new AbortController();
  controllers.set(key, ac);
  const checked = { text: prepared.text, scope: prepared.scope, truncated, range: prepared.range };
  useAiCheck.getState().setCheck(key, { status: "running", checked });
  const r = await runCheck(projectId, prepared.text, ac.signal);
  if (controllers.get(key) !== ac) return; // cancelled or replaced meanwhile
  controllers.delete(key);
  const { setCheck } = useAiCheck.getState();
  if ("result" in r) setCheck(key, { status: "done", result: r.result, checked });
  else if (r.error.code === "cancelled") setCheck(key, null);
  else setCheck(key, { status: "error", error: r.error, checked });
}

export function cancelCheck(projectId: string, path: string) {
  const key = checkKey(projectId, path);
  controllers.get(key)?.abort();
  controllers.delete(key);
  useAiCheck.getState().setCheck(key, null);
}
