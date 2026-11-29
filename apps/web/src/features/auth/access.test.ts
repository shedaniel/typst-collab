// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { applyAccess, canCommentNow, canEditNow, commentsViaRest, FULL_ACCESS, useAccess } from "./access";
import { resetAuthForTests, useAuth } from "~/lib/auth";

const accounts = () => useAuth.setState({ mode: "accounts" });
beforeEach(() => { resetAuthForTests(); useAccess.setState({ projectId: null, ...FULL_ACCESS }); });

describe("role gating", () => {
  it("none mode: everything is allowed and nothing goes through REST", () => {
    expect([canEditNow(), canCommentNow(), commentsViaRest()]).toEqual([true, true, false]);
  });
  it("viewer: read-only, no comments", () => {
    accounts();
    applyAccess("p", { role: "viewer", canEdit: false, canComment: false, canManage: false, canClone: false });
    expect([canEditNow(), canCommentNow(), commentsViaRest()]).toEqual([false, false, false]);
  });
  it("commenter: read-only text, comments go through REST", () => {
    accounts();
    applyAccess("p", { role: "commenter", canEdit: false, canComment: true, canManage: false, canClone: false });
    expect([canEditNow(), canCommentNow(), commentsViaRest()]).toEqual([false, true, true]);
  });
  it("editor and owner write the document themselves", () => {
    accounts();
    applyAccess("p", { role: "editor", canEdit: true, canComment: true, canManage: false, canClone: false });
    expect([canEditNow(), commentsViaRest()]).toEqual([true, false]);
    applyAccess("p", { role: "owner", canEdit: true, canComment: true, canManage: true, canClone: false });
    expect(useAccess.getState().canManage).toBe(true);
  });
  it("the server refusing writes (read-only message) turns an editor read-only, and a commenter's comments to REST", () => {
    accounts();
    applyAccess("p", { role: "editor", canEdit: true, canComment: true, canManage: false, canClone: false });
    useAccess.setState({ denied: "viewer" });
    expect(canEditNow()).toBe(false);
    expect(commentsViaRest()).toBe(true);
  });
  it("CodeMirror's readOnly facet blocks typing commands but the guard also covers programmatic edits (see extensions)", () => {
    const s = EditorState.create({ doc: "x", extensions: [EditorState.readOnly.of(true)] });
    expect(s.readOnly).toBe(true);
  });
});
