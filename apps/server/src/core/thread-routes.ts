import type { Context, Hono } from "hono";
import { z } from "zod";
import { authOf } from "../auth";
import type { AppContext } from "../context";
import type { ProjectStoreImpl } from "./store";
import { AppError, NotFoundError } from "./errors";
import { json, serverOf } from "./http";
import { sameAuthor } from "../auth/roles";

/**
 * Comment / suggestion endpoints for callers who cannot write the Y.Doc (commenters) but usable by every role that may comment.
 * They call the same store methods as MCP, with the signed-in account as actor (editors keep writing threads straight into the Y.Doc).
 *
 *  GET  /api/projects/:id/threads?file=&includeResolved=1        ThreadInfo[]            (project:read)
 *  POST /api/projects/:id/threads {kind,file,from,to,text?,replacement?}   201 ThreadInfo (project:comment)
 *  POST /api/projects/:id/threads/:tid/replies {text}            ThreadInfo              (project:comment)
 *  POST /api/projects/:id/threads/:tid/resolve {resolved}        ThreadInfo              (project:comment; commenters: own threads only)
 *  POST /api/projects/:id/threads/:tid/accept | /reject          ThreadInfo              (project:edit)
 *  PATCH  /api/projects/:id/threads/:tid/messages/:mid {text}    ThreadInfo              (project:comment; your own message only)
 *  DELETE /api/projects/:id/threads/:tid/messages/:mid           {ok, threadDeleted, thread}  (own message; owners/admins any; the root message = the thread)
 *  DELETE /api/projects/:id/threads/:tid                         {ok}                    (your own thread without other people's replies; owners/admins any)
 */
export function mountThreads(app: Hono, ctx: AppContext, core: ProjectStoreImpl) {
  const { store } = ctx;
  const auth0 = authOf(ctx);
  const P = "/api/projects/:id/threads";
  const actor = (c: Context) => ctx.identityFromRequest(c.req.raw, serverOf(c));

  app.get(P, async (c) => {
    const file = c.req.query("file");
    const includeResolved = /^(1|true)$/i.test(c.req.query("includeResolved") ?? "");
    return c.json(await store.listThreads(c.req.param("id"), { file: file || undefined, includeResolved }));
  });

  app.post(P, async (c) => {
    const body = await json(c, z.object({
      kind: z.enum(["comment", "suggestion", "pin"]), file: z.string(), from: z.number().int(), to: z.number().int(),
      text: z.string().optional(), replacement: z.string().optional(),
    }));
    return c.json(await store.createThread(c.req.param("id"), body, actor(c)), 201);
  });

  app.post(`${P}/:threadId/replies`, async (c) => {
    const body = await json(c, z.object({ text: z.string() }));
    return c.json(await store.replyThread(c.req.param("id"), c.req.param("threadId"), body.text, actor(c)));
  });

  app.post(`${P}/:threadId/resolve`, async (c) => {
    const body = await json(c, z.object({ resolved: z.boolean() }));
    const id = c.req.param("id"), threadId = c.req.param("threadId");
    const auth = authOf(ctx);
    if (auth.mode === "accounts") {
      const role = auth.roleOf(c.get("principal"), id)?.role;
      if (role === "commenter") { // commenters resolve (and reopen) only threads they started
        const t = (await store.listThreads(id, { includeResolved: true })).find((x) => x.id === threadId);
        if (!t) throw new NotFoundError("Thread not found");
        if (!sameAuthor(t.author, c.get("principal"))) throw new AppError(403, "forbidden", "You can only resolve threads you started.");
      }
    }
    return c.json(await store.resolveThread(id, threadId, body.resolved, actor(c)));
  });

  app.post(`${P}/:threadId/accept`, async (c) => c.json(await store.acceptSuggestion(c.req.param("id"), c.req.param("threadId"), actor(c))));
  app.post(`${P}/:threadId/reject`, async (c) => c.json(await store.rejectSuggestion(c.req.param("id"), c.req.param("threadId"), actor(c))));

  // ---- edit / delete (own comments; owners and admins may delete any)
  const isManager = (c: Context) => {
    if (auth0.mode === "none") return true;
    return auth0.roleOf(c.get("principal"), c.req.param("id")!)?.role === "owner";
  };
  const mineOrThrow = (c: Context, author: { userId?: string; authorId?: string }, what: string) => {
    if (auth0.mode !== "none" && !sameAuthor(author, c.get("principal"))) throw new AppError(403, "forbidden", `You can only change ${what} you wrote.`);
  };
  const loadThread = async (c: Context) => {
    const t = (await store.listThreads(c.req.param("id")!, { includeResolved: true })).find((x) => x.id === c.req.param("threadId"));
    if (!t) throw new NotFoundError("Thread not found");
    return t;
  };
  const removeThread = async (c: Context, t: Awaited<ReturnType<typeof loadThread>>) => {
    if (!isManager(c)) {
      mineOrThrow(c, t.author, "threads");
      const others = t.messages.some((m) => !(auth0.mode === "none" || sameAuthor(m.author, c.get("principal"))));
      if (others) throw new AppError(403, "forbidden", "Only the project owner can delete a thread that has replies from other people.");
    }
    await core.deleteThread(c.req.param("id")!, t.id, actor(c));
  };

  app.patch(`${P}/:threadId/messages/:messageId`, async (c) => {
    const body = await json(c, z.object({ text: z.string() }));
    const t = await loadThread(c);
    const msg = t.messages.find((m) => m.id === c.req.param("messageId"));
    if (!msg) throw new NotFoundError("Message not found");
    mineOrThrow(c, msg.author, "messages"); // not even owners rewrite other people's words
    return c.json(await core.editThreadMessage(c.req.param("id")!, t.id, msg.id, body.text, actor(c)));
  });

  app.delete(`${P}/:threadId/messages/:messageId`, async (c) => {
    const t = await loadThread(c);
    const i = t.messages.findIndex((m) => m.id === c.req.param("messageId"));
    if (i < 0) throw new NotFoundError("Message not found");
    if (i === 0 && t.kind === "comment") { await removeThread(c, t); return c.json({ ok: true, threadDeleted: true, thread: null }); } // the root message is the thread
    if (!isManager(c)) mineOrThrow(c, t.messages[i]!.author, "messages");
    return c.json({ ok: true, threadDeleted: false, thread: await core.deleteThreadMessage(c.req.param("id")!, t.id, t.messages[i]!.id, actor(c)) });
  });

  app.delete(`${P}/:threadId`, async (c) => {
    await removeThread(c, await loadThread(c));
    return c.json({ ok: true });
  });
}
