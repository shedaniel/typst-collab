import { create } from "zustand";
import type { AccountUsage, ProjectUsageInfo, QuotaLevel } from "@typst-collab/shared";
import { formatBytes } from "~/lib/time";
import { isAccounts, isGuest } from "~/lib/auth";
import { usageApi } from "./authApi";

/** How full a storage meter is, with the words and colour for it. */
export type MeterTone = "ok" | "warn" | "high" | "full" | "over";
export interface Meter {
  /** `limit` is null or 0: nothing to fill. */
  unlimited: boolean;
  /** 0 to 1 for the bar (never more); `percent` is the real figure, which may exceed 100. */
  fraction: number;
  percent: number;
  tone: MeterTone;
  used: string;
  limit: string | null;
  /** "412 MB of 1 GB" / "412 MB, no limit". */
  text: string;
  /** A short sentence when there is something to say (80 %, 90 %, full, over). */
  hint: string | null;
}

/** Warn at 80 and 90 %, red at 100 % (uploads paused), and say so at 110 % (edits that add text are dropped). */
export function meterFor(used: number, limit: number | null | undefined): Meter {
  const u = Math.max(0, used);
  if (!limit || limit <= 0) return { unlimited: true, fraction: 0, percent: 0, tone: "ok", used: formatBytes(u), limit: null, text: `${formatBytes(u)}, no limit`, hint: null };
  const ratio = u / limit;
  const percent = Math.floor(ratio * 100);
  const tone: MeterTone = ratio >= 1.1 ? "over" : ratio >= 1 ? "full" : ratio >= 0.9 ? "high" : ratio >= 0.8 ? "warn" : "ok";
  const hint = tone === "over" ? "Over the limit: edits that add text are not being saved. Free space now."
    : tone === "full" ? "Full: uploads, imports, copies and new projects are paused."
    : tone === "high" ? "Almost full. Delete what you no longer need."
    : tone === "warn" ? "Getting full." : null;
  return { unlimited: false, fraction: Math.min(1, ratio), percent, tone, used: formatBytes(u), limit: formatBytes(limit), text: `${formatBytes(u)} of ${formatBytes(limit)}`, hint };
}

export const levelTone = (l: QuotaLevel): MeterTone => (l === "hard" ? "over" : l === "soft" ? "full" : "ok");

interface UsageState {
  account: AccountUsage | null;
  error: string | null;
  loading: boolean;
}
export const useUsage = create<UsageState>(() => ({ account: null, error: null, loading: false }));

let last = 0;
let inflight: Promise<void> | null = null;
/** Re-read the account's storage. Throttled: callers may ask after every upload. `force` skips the throttle. */
export function refreshUsage(force = false): Promise<void> {
  if (!isAccounts() || isGuest()) return Promise.resolve();
  if (inflight) return inflight;
  if (!force && Date.now() - last < 3000) return Promise.resolve();
  last = Date.now();
  useUsage.setState({ loading: true });
  inflight = usageApi.account().then(
    (account) => useUsage.setState({ account, error: null, loading: false }),
    (e) => useUsage.setState({ error: e instanceof Error ? e.message : String(e), loading: false }),
  ).finally(() => { inflight = null; });
  return inflight;
}

export function resetUsageForTests() { useUsage.setState({ account: null, error: null, loading: false }); last = 0; inflight = null; }

/** The numbers of one project's storage (owners and admins): a breakdown, not a meter. */
export interface Breakdown { part: "assets" | "text" | "versions"; label: string; bytes: number; share: number }
export function breakdownOf(u: Pick<ProjectUsageInfo, "assetBytes" | "textBytes" | "versionBytes" | "totalBytes">): Breakdown[] {
  const total = Math.max(1, u.assetBytes + u.textBytes + u.versionBytes);
  return ([["assets", "Assets", u.assetBytes], ["text", "Text", u.textBytes], ["versions", "Versions", u.versionBytes]] as const).map(([part, label, bytes]) => ({ part, label, bytes, share: bytes / total }));
}
