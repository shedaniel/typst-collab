import type { Context, Hono } from "hono";
import { z } from "zod";
import { authOf } from "../auth";
import type { AppContext } from "../context";
import { AppError, NotFoundError } from "./errors";
import { json, serverOf } from "./http";

/**
 * Comment / suggestion endpoints for callers who cannot write the Y.Doc (commenters) but usable by every role that may comment.
 * They call the same store methods as MCP, with the signed-in account as actor (editors keep writing threads straight into the Y.Doc).
 *
 *  GET  /api/projects/:id/threads?file=&includeResolved=1        ThreadInfo[]            (project:read)
 *  POST /api/projects/:id/threads {kind,file,from,to,text?,replacement?}   201 ThreadInfo (project:comment)
 *  POST /api/projects/:id/threads/:tid/replies {text}            ThreadInfo              (project:comment)
 *  POST /api/projects/:id/threads/:tid/resolve {resolved}        ThreadInfo              (project:comment; commenters: own threads only)
 *  POST /api/projects/:id/threads/:tid/accept | /reject          ThreadInfo              (project:edit)
 */
export function mountThreads(app: Hono, ctx: AppContext) {
  const { store } = ctx;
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
        if (t.author.userId !== c.get("principal").userId) throw new AppError(403, "forbidden", "You can only resolve threads you started.");
      }
    }
    return c.json(await store.resolveThread(id, threadId, body.resolved, actor(c)));
  });

  app.post(`${P}/:threadId/accept`, async (c) => c.json(await store.acceptSuggestion(c.req.param("id"), c.req.param("threadId"), actor(c))));
  app.post(`${P}/:threadId/reject`, async (c) => c.json(await store.rejectSuggestion(c.req.param("id"), c.req.param("threadId"), actor(c))));
}
