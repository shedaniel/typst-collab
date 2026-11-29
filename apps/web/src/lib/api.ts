import type {
  ApiErrorBody, AssetMeta, ProjectSummary, TemplateSummary, TreeEntry, Version, VersionSummary,
} from "@typst-collab/shared";
import { identityHeaders } from "./identity";

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Where auth failures from anywhere (REST, uploads, streams) are reported; the auth store installs the handler.
 * A 401 `unauthenticated` ends the session, `setup_required` / `password_change_required` send the user to the forced screen.
 */
export const authEvents: { onFailure: ((e: ApiError) => void) | null } = { onFailure: null };
export const reportAuthFailure = (e: ApiError) => { if (e.status === 401 || e.status === 403) authEvents.onFailure?.(e); };

/** GET /api/projects/:id/export-options */
export interface ExportCapabilities { standards: string[]; supportsTags: boolean; supportsPages: boolean }

export interface ServerConfig {
  publicUrl: string | null;
  mcpUrl: string;
  version: string;
  typstVersion: string;
}

/** For raw `fetch` call sites (streams, exports, lookups): report a 401/403 the way `request()` does. */
export async function checkAuthResponse(res: Response): Promise<void> {
  if (res.status === 401 || res.status === 403) reportAuthFailure(await toError(res.clone()));
}

const enc = (path: string) => path.split("/").map(encodeURIComponent).join("/");

async function toError(res: Response): Promise<ApiError> {
  let code = "http_error";
  let message = `${res.status} ${res.statusText}`;
  let details: unknown;
  try {
    const body = (await res.json()) as ApiErrorBody;
    if (body?.error) {
      code = body.error.code;
      message = body.error.message;
      details = body.error.details;
    }
  } catch {
    /* non-JSON error body */
  }
  const retry = Number(res.headers.get("retry-after"));
  if (!details && retry > 0) details = { retryAfterSec: retry };
  return new ApiError(res.status, code, message, details);
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.method && init.method !== "GET") for (const [k, v] of Object.entries(identityHeaders())) headers.set(k, v);
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers });
  } catch {
    throw new ApiError(0, "network", "Cannot reach the server. Check your connection and try again.");
  }
  if (!res.ok) { const err = await toError(res); reportAuthFailure(err); throw err; }
  return res;
}

const json = async <T>(path: string, init?: RequestInit): Promise<T> => (await request(path, init)).json() as Promise<T>;
const send = (method: string, body?: unknown) => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

/** For feature code that adds its own endpoints (auth, admin, sharing). */
export const apiJson = json;
export const apiSend = send;
export const apiRequest = request;

export const api = {
  config: () => json<ServerConfig>("/api/config"),
  projects: () => json<ProjectSummary[]>("/api/projects"),
  project: (id: string) => json<ProjectSummary>(`/api/projects/${id}`),
  createProject: (name: string, templateId?: string) => json<ProjectSummary>("/api/projects", send("POST", { name, templateId })),
  updateProject: (id: string, patch: { name?: string; mainFile?: string }) => json<ProjectSummary>(`/api/projects/${id}`, send("PATCH", patch)),
  deleteProject: async (id: string) => void (await request(`/api/projects/${id}`, { method: "DELETE" })),
  templates: () => json<TemplateSummary[]>("/api/templates"),
  importZip: (file: File, name?: string) => {
    const form = new FormData();
    form.set("file", file);
    if (name) form.set("name", name);
    return json<ProjectSummary>("/api/projects/import", { method: "POST", body: form });
  },
  tree: (id: string) => json<TreeEntry[]>(`/api/projects/${id}/tree`),
  readFile: async (id: string, path: string) => (await request(`/api/projects/${id}/files/${enc(path)}`)).text(),
  writeFile: async (id: string, path: string, content: string) =>
    void (await request(`/api/projects/${id}/files/${enc(path)}`, { method: "PUT", headers: { "Content-Type": "text/plain; charset=utf-8" }, body: content })),
  move: async (id: string, from: string, to: string) => void (await request(`/api/projects/${id}/move`, send("POST", { from, to }))),
  mkdir: async (id: string, path: string) => void (await request(`/api/projects/${id}/dirs`, send("POST", { path }))),
  remove: async (id: string, path: string) => void (await request(`/api/projects/${id}/files/${enc(path)}`, { method: "DELETE" })),
  versions: (id: string) => json<VersionSummary[]>(`/api/projects/${id}/versions`),
  version: (id: string, vid: string) => json<Version>(`/api/projects/${id}/versions/${vid}`),
  createVersion: (id: string, label?: string) => json<VersionSummary>(`/api/projects/${id}/versions`, send("POST", { label })),
  restoreVersion: async (id: string, vid: string) => void (await request(`/api/projects/${id}/versions/${vid}/restore`, { method: "POST" })),
  /** What the server's typst can export (PDF standards, tagging, page selections). */
  exportOptions: (id: string) => json<ExportCapabilities>(`/api/projects/${id}/export-options`),
};

export const assetUrl = (projectId: string, path: string) => `/api/projects/${projectId}/assets/${enc(path)}`;
export const exportUrl = (projectId: string, kind: "pdf" | "zip") => `/api/projects/${projectId}/export.${kind}`;

/** XHR-based upload so we can report progress. */
export function uploadAsset(
  projectId: string, path: string, file: Blob, onProgress?: (fraction: number) => void,
): Promise<AssetMeta> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", assetUrl(projectId, path));
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    for (const [k, v] of Object.entries(identityHeaders())) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onerror = () => reject(new ApiError(0, "network", "Upload failed: the connection dropped."));
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText) as AssetMeta); } catch { reject(new ApiError(xhr.status, "bad_response", "Unexpected server response.")); }
        return;
      }
      let message = `Upload failed (${xhr.status})`, code = "upload_failed";
      try { const e = (JSON.parse(xhr.responseText) as ApiErrorBody).error; message = e.message; code = e.code; } catch { /* keep default */ }
      const err = new ApiError(xhr.status, code, message);
      reportAuthFailure(err);
      reject(err);
    };
    xhr.send(file);
  });
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
