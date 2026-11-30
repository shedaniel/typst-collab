import { beforeEach, describe, expect, it } from "vitest";
import { bannerFor, DROPPED_TTL_MS, emptyNotice, REFUSAL_TTL_MS, useStorageNotice, type NoticeState } from "./storageNotice";

const owner = { isOwner: true, isAdmin: false }, collab = { isOwner: false, isAdmin: false }, admin = { isOwner: false, isAdmin: true };
const T = 1_000_000;
const st = (p: Partial<NoticeState>): NoticeState => ({ ...emptyNotice, ...p });

describe("the storage banner state machine", () => {
  it("nothing to say while the owner is under the limit", () => {
    expect(bannerFor(st({ base: "ok" }), T, owner)).toBeNull();
    expect(bannerFor(emptyNotice, T, collab)).toBeNull();
  });
  it("owner at 100 %: soft banner with the way out; at 110 %: hard banner", () => {
    const soft = bannerFor(st({ base: "soft" }), T, owner)!;
    expect(soft).toMatchObject({ kind: "soft", action: "storage" }); expect(soft.text).toMatch(/Text edits still save/);
    const hard = bannerFor(st({ base: "hard" }), T, owner)!;
    expect(hard).toMatchObject({ kind: "hard", action: "storage" }); expect(hard.text).toMatch(/not being saved/);
  });
  it("a dropped edit beats everything and is the 'Not saved: storage limit' notice, for 20 seconds", () => {
    const s = st({ base: "hard", dropped: { reason: "quota-exceeded", at: T } });
    const b = bannerFor(s, T + 1000, owner)!;
    expect(b.kind).toBe("unsaved"); expect(b.title).toBe("Not saved: storage limit"); expect(b.text).toMatch(/removed what you just typed/);
    expect(bannerFor(s, T + DROPPED_TTL_MS - 1, owner)!.kind).toBe("unsaved");
    expect(bannerFor(s, T + DROPPED_TTL_MS, owner)!.kind).toBe("hard"); // back to the standing level
    expect(bannerFor(st({ dropped: { reason: "doc-too-large", at: T } }), T, owner)!.title).toMatch(/text size limit/);
    expect(bannerFor(st({ dropped: { reason: "project-size-limit", at: T } }), T, owner)!.title).toMatch(/project size limit/);
  });
  it("collaborators are never pointed at Storage and are told it is the owner", () => {
    const b = bannerFor(st({ dropped: { reason: "quota-exceeded", at: T }, ownerName: "Quinn" }), T, collab)!;
    expect(b.action).toBeNull(); expect(b.text).toMatch(/The owner, Quinn, has used all their storage/);
  });
  it("a refusal teaches a collaborator (who cannot read the owner's usage) for 30 minutes", () => {
    const s = st({ refusal: { level: "soft", at: T, ownerName: "Quinn", isOwner: false }, ownerName: "Quinn" });
    const b = bannerFor(s, T + 1000, collab)!;
    expect(b).toMatchObject({ kind: "soft", action: null }); expect(b.title).toMatch(/owner of this project is out of storage/);
    expect(bannerFor(s, T + REFUSAL_TTL_MS + 1, collab)).toBeNull();
    expect(bannerFor(st({ refusal: { level: "hard", at: T, ownerName: null, isOwner: false } }), T, collab)!.kind).toBe("hard");
  });
  it("an owner's own usage read is authoritative: an old refusal does not override 'ok'", () => {
    expect(bannerFor(st({ base: "ok", refusal: { level: "soft", at: T, ownerName: null, isOwner: true } }), T, owner)).toBeNull();
    expect(bannerFor(st({ base: null, refusal: { level: "soft", at: T, ownerName: null, isOwner: true } }), T, owner)!.kind).toBe("soft"); // nothing read yet
  });
  it("a collaborator learns the owner's level from the access call, before anything is refused, and it wins over an older refusal", () => {
    const full = bannerFor(st({ ownerLevel: "full", ownerName: "Quinn" }), T, collab)!;
    expect(full).toMatchObject({ kind: "soft", action: null }); expect(full.title).toBe("The owner of this project is out of storage"); expect(full.text).toMatch(/Uploads are disabled/);
    expect(bannerFor(st({ ownerLevel: "over", ownerName: "Quinn" }), T, collab)!.kind).toBe("hard");
    expect(bannerFor(st({ ownerLevel: "warn" }), T, collab)).toBeNull(); expect(bannerFor(st({ ownerLevel: "ok" }), T, collab)).toBeNull();
    expect(bannerFor(st({ ownerLevel: "ok", refusal: { level: "soft", at: T, ownerName: null, isOwner: false } }), T, collab)).toBeNull();
  });
  it("the refused new file (file-limit) has its own words", () => {
    const b = bannerFor(st({ dropped: { reason: "file-limit", at: T } }), T, owner)!;
    expect(b.title).toBe("Not created: file limit"); expect(b.text).toMatch(/removed the new file/);
  });
  it("administrators are not limited: no standing banner, only a dropped edit", () => {
    expect(bannerFor(st({ base: "hard", refusal: { level: "hard", at: T, ownerName: "Q", isOwner: false } }), T, admin)).toBeNull();
    expect(bannerFor(st({ dropped: { reason: "quota-exceeded", at: T } }), T, admin)!.kind).toBe("unsaved");
  });
});

describe("the notice store", () => {
  beforeEach(() => useStorageNotice.getState().reset());
  it("setQuota feeds the level for collaborators and the base for owners; no `quotaLevel` means no limit", () => {
    const s = useStorageNotice.getState();
    s.setQuota({ level: "over", ownerName: "Quinn", usedBytes: 2, limitBytes: 1 }, true);
    expect(useStorageNotice.getState()).toMatchObject({ ownerLevel: "over", base: "hard", ownerName: "Quinn" });
    s.setQuota({ level: "full", ownerName: "Quinn" }, false); expect(useStorageNotice.getState()).toMatchObject({ ownerLevel: "full", base: "hard" }); // a collaborator never sets the owner's base
    s.setQuota(undefined, true); expect(useStorageNotice.getState()).toMatchObject({ ownerLevel: null, base: "ok" });
  });
  it("records refusals (not project-count ones) and dropped edits (only limit reasons), and a fresh 'ok' read clears the refusal", () => {
    const s = useStorageNotice.getState();
    s.refused("upload_too_large", {}); expect(useStorageNotice.getState().refusal).toBeNull();
    s.refused("quota_exceeded", { what: "projects", level: "soft" }); expect(useStorageNotice.getState().refusal).toBeNull();
    s.refused("quota_exceeded", { level: "hard", isOwner: false, owner: { displayName: "Quinn" } }, T);
    expect(useStorageNotice.getState().refusal).toMatchObject({ level: "hard", ownerName: "Quinn", isOwner: false, at: T });
    s.droppedBy("read-only:viewer"); expect(useStorageNotice.getState().dropped).toBeNull();
    s.droppedBy("project-size-limit", T); expect(useStorageNotice.getState().dropped).toEqual({ reason: "project-size-limit", at: T });
    s.setBase("ok", "Quinn"); expect(useStorageNotice.getState().refusal).toBeNull();
  });
});
