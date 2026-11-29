// @vitest-environment happy-dom
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import * as Y from "yjs";
import { afterEach, describe, expect, it } from "vitest";
import { getFiles } from "@typst-collab/shared";
import { useProjectEntries } from "./hooks";
import type { CollabSession } from "./session";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let cleanup: (() => void) | null = null;
afterEach(() => { cleanup?.(); cleanup = null; document.body.innerHTML = ""; });

const sessionFor = (doc: Y.Doc) => ({ doc }) as unknown as CollabSession;

function Tree({ session }: { session: CollabSession }) {
  const entries = useProjectEntries(session);
  return <ul>{entries.map((e) => <li key={e.path}>{e.path}</li>)}{entries.length === 0 && <li>No files yet.</li>}</ul>;
}

/** Applies a remote update after the tree rendered but before its subscription exists (layout effects run before passive ones). */
function LateRemoteUpdate({ doc }: { doc: Y.Doc }) {
  useLayoutEffect(() => {
    const remote = new Y.Doc();
    getFiles(remote).set("main.typ", new Y.Text("hello"));
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote), "bc"); // what a BroadcastChannel message from another tab does
  }, [doc]);
  return null;
}

describe("project tree and Yjs updates that land before the subscription", () => {
  it("shows files applied between the first render and the effect (two tabs of one browser)", () => {
    const doc = new Y.Doc();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    cleanup = () => act(() => root.unmount());
    act(() => root.render(<><Tree session={sessionFor(doc)} /><LateRemoteUpdate doc={doc} /></>));
    expect(host.textContent).toContain("main.typ");
    expect(host.textContent).not.toContain("No files yet.");
  });

  it("keeps following later updates", () => {
    const doc = new Y.Doc();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    cleanup = () => act(() => root.unmount());
    act(() => root.render(<Tree session={sessionFor(doc)} />));
    expect(host.textContent).toContain("No files yet.");
    act(() => { getFiles(doc).set("a.typ", new Y.Text("x")); });
    expect(host.textContent).toContain("a.typ");
  });
});
