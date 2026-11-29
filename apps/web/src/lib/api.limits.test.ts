// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, apiJson, apiSend, limitEvents, ApiError } from "./api";
import { resetAuthForTests, useAuth } from "./auth";
import { countdownActive, countdownToast, handleLimit, stopCountdownForTests } from "~/features/auth/limitNotices";
import { useToasts, toast } from "./toasts";
import { useStorageNotice } from "~/features/auth/storageNotice";
import { resetUsageForTests } from "~/features/auth/usage";

const res = (status: number, body: unknown, headers: Record<string, string> = {}) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } }));
const err = (code: string, message = "server text", details?: unknown) => ({ error: { code, message, details } });

beforeEach(() => { vi.useFakeTimers(); resetAuthForTests(); resetUsageForTests(); useStorageNotice.getState().reset(); useToasts.setState({ toasts: [] }); useAuth.setState({ mode: "accounts" }); });
afterEach(() => { stopCountdownForTests(); vi.useRealTimers(); vi.unstubAllGlobals(); limitEvents.onRetry = limitEvents.onRetry; });

describe("errors from the server read in words", () => {
  it("a quota refusal carries our message, the server's details and the wait", async () => {
    vi.stubGlobal("fetch", vi.fn(() => res(413, err("quota_exceeded", "Storage quota exceeded", { level: "soft", isOwner: false, owner: { displayName: "Quinn" }, usedBytes: 1048576, limitBytes: 1048576 }))));
    const e = await api.createProject("x").catch((x) => x) as ApiError;
    expect(e.code).toBe("quota_exceeded"); expect(e.message).toMatch(/The owner, Quinn, has used all their storage/); expect((e.details as { isOwner: boolean }).isOwner).toBe(false);
  });
  it("Retry-After lands in the details so the message can say how long", async () => {
    vi.stubGlobal("fetch", vi.fn(() => res(429, err("rate_limited", "slow"), { "retry-after": "30" })));
    const p = apiJson("/api/projects/p/threads", apiSend("POST", {})).catch((x) => x) as Promise<ApiError>;
    const e = await p;
    expect(e.message).toBe("Too many requests. Try again in 30 seconds.");
  });
});

describe("429 on a request that changes nothing is repeated after the wait", () => {
  it("a GET waits Retry-After (once told to the UI) and succeeds on the second try", async () => {
    const told: number[] = []; limitEvents.onRetry = (_e, s) => told.push(s);
    const f = vi.fn().mockImplementationOnce(() => res(429, err("rate_limited", "x", { retryAfterSec: 3 }), { "retry-after": "3" })).mockImplementation(() => res(200, [{ id: "p" }]));
    vi.stubGlobal("fetch", f);
    const p = api.projects();
    await vi.advanceTimersByTimeAsync(2900); expect(f).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(await p).toEqual([{ id: "p" }]); expect(f).toHaveBeenCalledTimes(2); expect(told).toEqual([3]);
  });
  it("a write is never repeated by itself", async () => {
    const f = vi.fn(() => res(429, err("rate_limited", "x", { retryAfterSec: 2 }), { "retry-after": "2" })); vi.stubGlobal("fetch", f);
    await expect(api.createProject("x")).rejects.toMatchObject({ code: "rate_limited" });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("a wait longer than 15 seconds is not hidden: the error comes straight back", async () => {
    const f = vi.fn(() => res(429, err("rate_limited_heavy", "x", { retryAfterSec: 60 }), { "retry-after": "60" })); vi.stubGlobal("fetch", f);
    await expect(api.projects()).rejects.toMatchObject({ code: "rate_limited_heavy" });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("gives up after two repeats", async () => {
    const f = vi.fn(() => res(429, err("rate_limited", "x", { retryAfterSec: 1 }), { "retry-after": "1" })); vi.stubGlobal("fetch", f);
    const p = api.projects().catch((e) => e);
    await vi.advanceTimersByTimeAsync(5000);
    expect((await p as ApiError).code).toBe("rate_limited"); expect(f).toHaveBeenCalledTimes(3);
  });
});

describe("the countdown toast", () => {
  it("counts down each second, then goes away", async () => {
    countdownToast("Slow down", 3, (n) => `Try again in ${n}`);
    expect(useToasts.getState().toasts[0]!.detail).toBe("Try again in 3");
    await vi.advanceTimersByTimeAsync(1000); expect(useToasts.getState().toasts[0]!.detail).toBe("Try again in 2");
    await vi.advanceTimersByTimeAsync(2100); expect(useToasts.getState().toasts).toHaveLength(0); expect(countdownActive()).toBe(false);
  });
  it("a rate-limit refusal starts one, and the caller's own error toast with the same words is not shown twice", async () => {
    handleLimit(new ApiError(429, "rate_limited", "Too many requests. Try again in 20 seconds.", { retryAfterSec: 20 }));
    expect(countdownActive()).toBe(true);
    toast.error("Couldn’t save", "Too many requests. Try again in 20 seconds.");
    expect(useToasts.getState().toasts).toHaveLength(1);
    toast.error("Couldn’t save", "Something else");
    expect(useToasts.getState().toasts).toHaveLength(2);
  });
  it("a quota refusal feeds the storage notice and re-reads usage; the editor-session cap is left to the status bar", async () => {
    vi.stubGlobal("fetch", vi.fn(() => res(200, { usedBytes: 1, limitBytes: 2, level: "ok", projects: { count: 0, max: null }, byProject: [], limits: {} })));
    handleLimit(new ApiError(413, "quota_exceeded", "x", { level: "hard", isOwner: false, owner: { displayName: "Quinn" } }));
    expect(useStorageNotice.getState().refusal).toMatchObject({ level: "hard", ownerName: "Quinn" });
    handleLimit(new ApiError(429, "too_many_lsp", "x", { retryAfterSec: 5 }));
    expect(countdownActive()).toBe(false);
  });
  it("in none mode nothing is reported", () => {
    resetAuthForTests(); handleLimit(new ApiError(413, "quota_exceeded", "x", { level: "hard" }));
    expect(useStorageNotice.getState().refusal).toBeNull();
  });
});
