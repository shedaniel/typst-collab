// @vitest-environment happy-dom
import * as Y from "yjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createThread, getFiles, getThreads } from "@typst-collab/shared";
import { applyAccountIdentity, applyGuestIdentity } from "~/lib/identity";
import { resetAuthForTests, useAuth } from "~/lib/auth";
import { useWorkspace } from "~/features/workspace/store";
import { threadActions, me } from "./actions";

const ok = () => Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }));
let f: ReturnType<typeof vi.fn>;
beforeEach(() => { resetAuthForTests(); f = vi.fn(ok); vi.stubGlobal("fetch", f); useWorkspace.setState({ projectId: "p1" }); });
afterEach(() => { vi.unstubAllGlobals(); resetAuthForTests(); });

const withThread = () => {
  const doc = new Y.Doc();
  getFiles(doc).set("main.typ", new Y.Text("The quick brown fox"));
  const id = createThread(doc, { kind: "comment", file: "main.typ", from: 0, to: 3, author: { name: "Me", icon: "fox", color: "#111" } as never, text: "hello" } as never);
  const mid = (getThreads(doc).get(id)!.get("messages") as Y.Array<{ id: string }>).get(0).id;
  return { doc, id, mid };
};

describe("editing and deleting comments", () => {
  it("none mode writes the Y.Doc, exactly as before, and calls no endpoint", () => {
    const { doc, id, mid } = withThread();
    threadActions.edit(doc, id, mid, "changed");
    expect(((getThreads(doc).get(id)!.get("messages") as Y.Array<{ text: string; editedAt?: number }>).get(0))).toMatchObject({ text: "changed" });
    threadActions.remove(doc, id);
    expect(getThreads(doc).has(id)).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
  it("accounts mode goes over REST for every role (the server decides whose message it is)", async () => {
    useAuth.setState({ mode: "accounts" });
    const { doc, id, mid } = withThread();
    threadActions.edit(doc, id, mid, "  changed ");
    await Promise.resolve();
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/projects/p1/threads/${id}/messages/${mid}`);
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ text: "changed" });
    threadActions.removeMessage(id, mid); threadActions.remove(doc, id);
    await Promise.resolve();
    expect((f.mock.calls[1] as unknown as [string, RequestInit])[1].method).toBe("DELETE");
    expect((f.mock.calls[2] as unknown as [string])[0]).toBe(`/api/projects/p1/threads/${id}`);
    expect(getThreads(doc).has(id)).toBe(true); // nothing local was touched
  });
});

describe("who a comment written straight into the document says it is from", () => {
  it("none mode: no stamp. An account: its author id. A guest: author id, guest flag and session id", () => {
    expect(me()).not.toHaveProperty("authorId");
    useAuth.setState({ mode: "accounts" });
    applyAccountIdentity({ id: "u1", displayName: "Ada", icon: "fox", color: "#111" });
    expect(me()).toMatchObject({ name: "Ada", authorId: "u:u1" });
    expect(me()).not.toHaveProperty("guest");
    applyGuestIdentity({ name: "Gina", icon: "fox", color: "#111", authorId: "g:l1:Gina", sessionId: "s-1" });
    expect(me()).toMatchObject({ name: "Gina", authorId: "g:l1:Gina", guest: true, sessionId: "s-1" });
  });
});
