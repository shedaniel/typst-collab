import type { Context } from "hono";
import type { z } from "zod";
import { ValidationError } from "./errors";

export const serverOf = (c: Context) => (c.env as { server?: unknown } | undefined)?.server;

/** Parse + validate a JSON body (400 `invalid_request` with the zod issues otherwise). */
export async function json<S extends z.ZodTypeAny>(c: Context, schema: S): Promise<z.infer<S>> {
  const raw = await c.req.json().catch(() => { throw new ValidationError("Request body must be valid JSON"); });
  const r = schema.safeParse(raw);
  if (!r.success) throw new ValidationError(r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  return r.data;
}
