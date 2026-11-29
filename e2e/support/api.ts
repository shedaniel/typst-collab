import { request, type APIRequestContext } from "@playwright/test";

export interface ApiResult<T = any> {
  status: number;
  ok: boolean;
  body: T;
  headers: Record<string, string>;
}

/**
 * A tiny JSON client with its own cookie jar. It sends the same-origin `Origin` header browsers send (mutating requests
 * without a matching Origin are refused with 403 `bad_origin` / `origin_required`).
 */
export class Api {
  private constructor(readonly ctx: APIRequestContext, readonly baseURL: string) {}

  static async create(baseURL: string, opts: { origin?: string | null } = {}): Promise<Api> {
    const origin = opts.origin === undefined ? new URL(baseURL).origin : opts.origin;
    const ctx = await request.newContext({ baseURL, extraHTTPHeaders: origin ? { Origin: origin } : {} });
    return new Api(ctx, baseURL);
  }

  async call<T = any>(method: string, path: string, opts: { json?: unknown; headers?: Record<string, string>; multipart?: Record<string, any>; data?: Buffer | string } = {}): Promise<ApiResult<T>> {
    const res = await this.ctx.fetch(path, { method, headers: opts.headers, data: opts.json !== undefined ? opts.json : opts.data, multipart: opts.multipart, failOnStatusCode: false, maxRedirects: 0 });
    const text = await res.text();
    let body: any = text;
    try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: res.status(), ok: res.ok(), body, headers: res.headers() };
  }
  get = <T = any>(path: string, headers?: Record<string, string>) => this.call<T>("GET", path, { headers });
  post = <T = any>(path: string, json?: unknown, headers?: Record<string, string>) => this.call<T>("POST", path, { json: json ?? {}, headers });
  put = <T = any>(path: string, json?: unknown) => this.call<T>("PUT", path, { json: json ?? {} });
  patch = <T = any>(path: string, json?: unknown) => this.call<T>("PATCH", path, { json: json ?? {} });
  del = <T = any>(path: string) => this.call<T>("DELETE", path);

  /** Sign in; the session cookie stays in this client's jar. Throws unless the login worked. */
  async login(username: string, password: string): Promise<any> {
    const r = await this.post("/api/auth/login", { username, password });
    if (!r.ok) throw new Error(`login ${username} failed: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }

  /** The raw session cookie (for injecting into a browser context or a websocket handshake). */
  async sessionCookie(): Promise<{ name: string; value: string }> {
    const st = await this.ctx.storageState();
    const c = st.cookies.find((x) => /tc_session$/.test(x.name));
    if (!c) throw new Error("no session cookie in this client");
    return { name: c.name, value: c.value };
  }

  dispose() { return this.ctx.dispose(); }
}
