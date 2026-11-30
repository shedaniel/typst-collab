import type { ApiError } from "~/lib/api";
import { limitEvents } from "~/lib/api";
import { isQuotaCode, isRateCode, retryAfterSec, waitLabel } from "~/lib/limits";
import { setToastSuppressor, useToasts } from "~/lib/toasts";
import { isAccounts } from "~/lib/auth";
import { useStorageNotice } from "./storageNotice";
import { refreshUsage } from "./usage";
import { refreshAccess } from "./access";
import { authApi } from "./authApi";

/**
 * One live toast that counts down. A second call while one is showing keeps the later end; when the time is up the toast goes and
 * `onDone` runs (the safe retry).
 */
let live: { id: number; until: number; timer: number } | null = null;
export function countdownToast(title: string, seconds: number, text: (left: number) => string) {
  const until = Date.now() + seconds * 1000;
  const left = () => Math.max(0, Math.ceil((until - Date.now()) / 1000));
  if (live) { window.clearInterval(live.timer); useToasts.getState().dismiss(live.id); live = null; }
  const id = useToasts.getState().push({ kind: "info", title, detail: text(left()) }, 0);
  const timer = window.setInterval(() => {
    const l = left();
    if (l <= 0) { window.clearInterval(timer); useToasts.getState().dismiss(id); if (live?.id === id) live = null; return; }
    useToasts.getState().update(id, { detail: text(l) });
  }, 1000);
  live = { id, until, timer };
  return id;
}
export const countdownActive = () => live !== null;
export function stopCountdownForTests() { if (live) { window.clearInterval(live.timer); live = null; } }

/** What the web app does when the server says "slow down" or "you are out of space". */
export function handleLimit(e: ApiError) {
  if (!isAccounts()) return;
  if (isQuotaCode(e.code)) {
    useStorageNotice.getState().refused(e.code, e.details);
    void refreshUsage(true);
    void refreshAccess(authApi.access, true); // the owner's level from the access call, now that something was refused
    return;
  }
  if (isRateCode(e.code)) {
    const s = retryAfterSec(e.details);
    if (e.code === "too_many_lsp") return; // the status bar says it
    if (s) countdownToast("Slow down", s, (n) => `Try again in ${waitLabel(n)}.`);
  }
}

export function handleRetry(_e: ApiError, wait: number) {
  countdownToast("Slow down", wait, (n) => `Retrying in ${waitLabel(n)}.`);
}

let installed = false;
export function installLimitNotices() {
  if (installed) return;
  installed = true;
  limitEvents.onLimit = handleLimit;
  limitEvents.onRetry = handleRetry;
  // the call sites toast the failure with its message; while a countdown shows the same thing, do not say it twice
  setToastSuppressor((detail) => countdownActive() && !!detail && /^(Too many (requests|compiles)|The server is busy)/.test(detail));
}
installLimitNotices();
