import { describe, expect, it } from "vitest";
import { isQuotaCode, isRateCode, limitMessage, retryAfterSec, storageReason, waitLabel } from "./limits";

const MB = 1024 * 1024;
describe("what each limit error says", () => {
  it("an owner out of storage is told what to do; the hard level says edits are not saved", () => {
    const soft = limitMessage("quota_exceeded", { level: "soft", usedBytes: 1024 * MB, limitBytes: 1024 * MB, isOwner: true })!;
    expect(soft).toMatch(/used all your storage \(1\.00 GB of 1\.00 GB\)/);
    expect(soft).toMatch(/Delete files you no longer need/);
    expect(soft).toMatch(/administrator/);
    const hard = limitMessage("quota_exceeded", { level: "hard", usedBytes: 1200 * MB, limitBytes: 1000 * MB, isOwner: true })!;
    expect(hard).toMatch(/over its limit/);
    expect(hard).toMatch(/changes that add text are not saved/);
  });
  it("a collaborator is told it is the OWNER who is out of space", () => {
    const m = limitMessage("quota_exceeded", { level: "soft", isOwner: false, owner: { id: "u", displayName: "Quinn" }, usedBytes: MB, limitBytes: MB })!;
    expect(m).toMatch(/The owner, Quinn, has used all their storage/);
    expect(m).toMatch(/Ask them to free space, or ask an administrator/);
    expect(limitMessage("quota_exceeded", { isOwner: false })).toMatch(/^The owner has used all their storage/);
  });
  it("the project-count limit is not about storage", () => {
    expect(limitMessage("quota_exceeded", { level: "soft", what: "projects", projects: 5, maxProjects: 5, isOwner: true })).toMatch(/limit of 5 projects/);
  });
  it("upload, file, project-size and document limits name their numbers", () => {
    expect(limitMessage("upload_too_large", { limitBytes: 25 * MB })).toMatch(/larger than the 25\.0 MB/);
    expect(limitMessage("file_limit", { limit: 500, count: 500 })).toMatch(/reached the 500 file limit \(it has 500 files\)/);
    expect(limitMessage("file_limit", { limit: 1, count: 1 })).toMatch(/1 file limit \(it has 1 file\)/);
    expect(limitMessage("project_size_limit", { limitBytes: 200 * MB })).toMatch(/size limit of 200\.0 MB/);
    expect(limitMessage("doc_too_large", { limitBytes: 64 * MB })).toMatch(/text of this project has reached its limit of 64\.0 MB/);
  });
  it("rate limits say how long to wait, compiles and editor sessions say what to do", () => {
    expect(limitMessage("rate_limited", { retryAfterSec: 12 })).toBe("Too many requests. Try again in 12 seconds.");
    expect(limitMessage("rate_limited_heavy", { retryAfterSec: 150 })).toMatch(/heavy.*3 minutes/);
    expect(limitMessage("rate_limited")).toMatch(/Wait a moment/);
    expect(limitMessage("too_many_compiles")).toMatch(/Too many compiles/);
    expect(limitMessage("too_many_lsp")).toBe("Too many editor sessions: close a tab.");
    expect(limitMessage("busy", { retryAfterSec: 5 })).toBe("The server is busy compiling right now. Try again in 5 seconds.");
  });
  it("anything else keeps the server's own message", () => {
    expect(limitMessage("payload_too_large")).toBeNull();
    expect(limitMessage("not_found")).toBeNull();
  });
  it("classifies codes and reads the wait", () => {
    expect(isQuotaCode("file_limit")).toBe(true); expect(isQuotaCode("rate_limited")).toBe(false); expect(isRateCode("too_many_lsp")).toBe(true);
    expect(retryAfterSec({ retryAfterSec: 4.2 })).toBe(5); expect(retryAfterSec({ retryAfterSec: 0 })).toBeNull(); expect(retryAfterSec(undefined)).toBeNull(); expect(retryAfterSec({ retryAfterSec: 99999 })).toBe(3600);
    expect(waitLabel(1)).toBe("1 second"); expect(waitLabel(45)).toBe("45 seconds"); expect(waitLabel(60 * 10)).toBe("10 minutes");
  });
  it("maps the Yjs permission-denied reasons that mean a limit", () => {
    expect(storageReason("quota-exceeded")).toBe("quota-exceeded"); expect(storageReason("doc-too-large")).toBe("doc-too-large"); expect(storageReason("project-size-limit")).toBe("project-size-limit");
    expect(storageReason("file-limit")).toBe("file-limit"); expect(storageReason("read-only:viewer")).toBeNull(); expect(storageReason(null)).toBeNull();
  });
});
