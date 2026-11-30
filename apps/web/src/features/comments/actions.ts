import { useSyncExternalStore } from "react";
import type * as Y from "yjs";
import {
  acceptSuggestion, addThreadMessage, createThread, deleteThread, editThreadMessage, getThreads, rejectSuggestion, setThreadResolved,
  type ClientIdentity, type ThreadKind,
} from "@typst-collab/shared";
import { useIdentity } from "~/lib/identity";
import { useWorkspace } from "~/features/workspace/store";
import { toast } from "~/lib/toasts";
import { commentsViaRest } from "~/features/auth/access";
import { authorStamp } from "~/features/auth/ownership";
import { commentApi } from "~/features/auth/authApi";
import { isAccounts } from "~/lib/auth";
import { apiJson, apiSend, errorMessage } from "~/lib/api";
import { ThreadIndex } from "./model";

/** Local thread writes use this origin. It is never tracked by an editor undo manager, so Cmd-Z never removes a reply. */
const ORIGIN = "threads";

const indexes = new WeakMap<Y.Doc, ThreadIndex>();
export function threadIndex(doc: Y.Doc): ThreadIndex {
  let ix = indexes.get(doc);
  if (!ix) { ix = new ThreadIndex(doc); indexes.set(doc, ix); doc.once("destroy", () => { ix!.destroy(); indexes.delete(doc); }); }
  return ix;
}

/** All threads of the project, re-rendering on any thread change or anchor move. */
export function useThreads(doc: Y.Doc) {
  const ix = threadIndex(doc);
  useSyncExternalStore(ix.subscribe, ix.snapshot);
  return ix.list;
}

export const me = (): ClientIdentity => {
  const { name, icon, color, ip, kind } = useIdentity.getState().identity;
  return { name, icon, color, ip, kind: kind ?? "human", ...authorStamp() };
};

function guard<T>(what: string, fn: () => T): T | null {
  try { return fn(); } catch (e) { toast.error(`Couldn’t ${what}`, e instanceof Error ? e.message : String(e)); return null; }
}

/**
 * Commenters cannot write the Y.Doc (the server drops it): their comments, replies and resolves go through the REST thread
 * endpoints, and show up in the document like anyone's once the server has written them.
 */
const rest = {
  async run(what: string, fn: () => Promise<unknown>) {
    try { await fn(); } catch (e) { toast.error(`Couldn’t ${what}`, errorMessage(e)); }
  },
  create(projectId: string, input: { kind: ThreadKind; file: string; from: number; to: number; text?: string; replacement?: string }) {
    return rest.run("add the comment", () => apiJson(`/api/projects/${projectId}/threads`, apiSend("POST", { ...input, text: input.text?.trim() || undefined })));
  },
  reply(projectId: string, id: string, text: string) { return rest.run("reply", () => apiJson(`/api/projects/${projectId}/threads/${id}/replies`, apiSend("POST", { text: text.trim() }))); },
  resolve(projectId: string, id: string, resolved: boolean) { return rest.run(resolved ? "resolve" : "reopen", () => apiJson(`/api/projects/${projectId}/threads/${id}/resolve`, apiSend("POST", { resolved }))); },
};
const projectIdOf = () => useWorkspace.getState().projectId ?? "";

export const threadActions = {
  create(doc: Y.Doc, input: { kind: ThreadKind; file: string; from: number; to: number; text?: string; replacement?: string }) {
    if (commentsViaRest()) { void rest.create(projectIdOf(), input); return null; }
    return guard("add the comment", () => {
      let id = "";
      doc.transact(() => { id = createThread(doc, { ...input, author: me(), text: input.text?.trim() || undefined }); }, ORIGIN);
      return id;
    });
  },
  reply(doc: Y.Doc, id: string, text: string) {
    if (commentsViaRest()) return void rest.reply(projectIdOf(), id, text);
    return guard("reply", () => doc.transact(() => addThreadMessage(doc, id, me(), text.trim()), ORIGIN));
  },
  edit(doc: Y.Doc, id: string, messageId: string, text: string) {
    // accounts mode: the server decides whose message it is (author ids), for every role
    if (isAccounts()) return void rest.run("edit the message", () => commentApi.editMessage(projectIdOf(), id, messageId, text.trim()));
    return guard("edit the message", () => editThreadMessage(doc, id, messageId, text.trim()));
  },
  /** One message (accounts mode only; the root message of a comment takes the whole thread with it). */
  removeMessage(threadId: string, messageId: string) {
    return rest.run("delete the message", () => commentApi.deleteMessage(projectIdOf(), threadId, messageId));
  },
  resolve(doc: Y.Doc, id: string, resolved: boolean) {
    if (commentsViaRest()) return void rest.resolve(projectIdOf(), id, resolved);
    return guard(resolved ? "resolve" : "reopen", () => setThreadResolved(doc, id, resolved, me()));
  },
  remove(doc: Y.Doc, id: string) {
    if (isAccounts()) return void rest.run("delete the thread", () => commentApi.deleteThread(projectIdOf(), id));
    return guard("delete the thread", () => deleteThread(doc, id));
  },
  reject(doc: Y.Doc, id: string) {
    return guard("reject the suggestion", () => rejectSuggestion(doc, id, me()));
  },
  /**
   * Accept with the open editor's undo manager as origin (when given) so text + status are one undo step in that editor.
   * The thread map is added to the manager's scope so undo also reopens the suggestion.
   */
  accept(doc: Y.Doc, id: string, undo?: Y.UndoManager | null) {
    return guard("apply the suggestion", () => {
      const m = getThreads(doc).get(id);
      const origin = undo ?? "suggestion-accept";
      if (undo) { undo.addToScope(getThreads(doc)); undo.stopCapturing(); }
      let ok = false;
      doc.transact(() => { ok = acceptSuggestion(doc, id, origin); if (ok) m?.set("resolvedBy", me()); }, origin);
      undo?.stopCapturing();
      if (!ok) toast.error("The suggestion can’t be applied", "Its text was deleted or it was already handled.");
      return ok;
    });
  },
};
