import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MAX_ASSET_BYTES, guessMime, isTextPath, normalizePath } from "@typst-collab/shared";
import { z } from "zod";
import { authOf } from "../auth";
import { announce, defineTool, formatBytes, PATH_RULES, PROJECT_ARG, resolveProject, ToolError, type McpDeps } from "./helpers";
import { FetchError, downloadUrl } from "./safe-fetch";

/** Upload cap for agents: base64 payloads and downloads. Smaller than the REST limit because both sit in memory. */
const MAX_UPLOAD_BYTES = Math.min(MAX_ASSET_BYTES, 25 * 1024 * 1024);
/** Largest image returned inline; most MCP clients reject bigger images. */
const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;
const INLINE_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function registerAssetTools(server: McpServer, deps: McpDeps): void {
  const { store } = deps.ctx;
  const project = z.string().describe(PROJECT_ARG);

  defineTool(server, "list_assets", {
    title: "List assets",
    description: "List binary assets (images, PDFs, fonts, data files) of a project with type and size. Custom fonts live in `fonts/` as .ttf/.otf/.ttc.",
    inputSchema: { project },
    annotations: { readOnlyHint: true },
  }, async ({ project: ref }) => {
    const p = await resolveProject(deps.ctx, ref);
    const assets = (await store.tree(p.id)).filter((e) => e.type === "asset");
    if (assets.length === 0) return "No assets. Add images or fonts with upload_asset.";
    return assets.map((a) => `${a.path}  ${a.mime ?? "application/octet-stream"}  ${formatBytes(a.size ?? 0)}`).join("\n");
  });

  defineTool(server, "upload_asset", {
    title: "Upload asset",
    description:
      "Add or replace a binary file (image, PDF, font, data file) in the project. Provide EITHER `url` (http/https; the server downloads it, up to 25 MB, 20 s; loopback and link-local addresses are blocked) " +
      "OR `base64` (raw base64 or a data: URI). Then reference it from Typst, e.g. `#image(\"img/logo.png\")`. Text formats (.typ, .bib, .csv, .json, .md, ...) must be created with write_file instead. " +
      `Custom fonts: path \`fonts/<Name>.ttf\` (or .otf). ${PATH_RULES}`,
    inputSchema: {
      project,
      path: z.string().describe("Destination, e.g. `img/logo.png`."),
      url: z.string().optional().describe("http(s) URL to download."),
      base64: z.string().optional().describe("File content, base64-encoded."),
      mime: z.string().optional().describe("Override the content type (default: from the download or the file extension)."),
    },
    annotations: { destructiveHint: true, idempotentHint: true },
  }, async ({ project: ref, path, url, base64, mime }) => {
    const p = await resolveProject(deps.ctx, ref);
    const target = normalizePath(path);
    if (isTextPath(target)) throw new ToolError(`"${target}" is a text format; create it with write_file.`);
    if ((url === undefined) === (base64 === undefined)) throw new ToolError("Provide exactly one of `url` or `base64`.");

    let data: Uint8Array;
    let contentType: string | null = null;
    if (url !== undefined) {
      try {
        ({ data, contentType } = await downloadUrl(url, Math.min(MAX_UPLOAD_BYTES, authOf(deps.ctx).limits.maxBytesFor(p.id, deps.actor)), { allowPrivate: deps.ctx.config.auth.allowPrivateFetch }));
      } catch (e) {
        if (e instanceof FetchError) throw new ToolError(e.message);
        throw e;
      }
    } else {
      const payload = base64!.replace(/^data:[^,]*;base64,/, "").replace(/\s+/g, "");
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) throw new ToolError("`base64` is not valid base64.");
      data = Buffer.from(payload, "base64");
      if (data.byteLength > MAX_UPLOAD_BYTES) throw new ToolError(`Decoded file is ${formatBytes(data.byteLength)}; the limit is ${formatBytes(MAX_UPLOAD_BYTES)}.`);
    }
    if (data.byteLength === 0) throw new ToolError("The file is empty.");
    const type = mime ?? (contentType && contentType !== "application/octet-stream" ? contentType : guessMime(target));
    const meta = await store.putAsset(p.id, target, data, type, deps.actor);
    announce(deps, p.id, target);
    return `Uploaded ${target} (${meta.mime}, ${formatBytes(meta.size)}). Use it in Typst with #image("${target}")${target.startsWith("fonts/") ? " — fonts are picked up automatically by name" : ""}.`;
  });

  defineTool(server, "read_asset", {
    title: "Read asset",
    description:
      "Look at an asset. PNG/JPEG/GIF/WebP images up to 4 MB are returned as image content so you can see them; for any other asset type (SVG, PDF, fonts, ...) only type, size and hash are reported. " +
      "To see how the compiled document looks, use render_page instead.",
    inputSchema: { project, path: z.string().describe("Asset path, e.g. `img/logo.png`.") },
    annotations: { readOnlyHint: true },
  }, async ({ project: ref, path }) => {
    const p = await resolveProject(deps.ctx, ref);
    const target = normalizePath(path);
    const asset = await store.getAsset(p.id, target);
    if (!asset) throw new ToolError(`Asset "${target}" does not exist. Use list_assets (text files are read with read_file).`);
    const { meta } = asset;
    const summary = `${target}: ${meta.mime}, ${formatBytes(meta.size)}, sha256 ${meta.hash.slice(0, 12)}`;
    if (!INLINE_IMAGE_MIMES.has(meta.mime) || meta.size > MAX_INLINE_IMAGE_BYTES) {
      await asset.body.cancel();
      return INLINE_IMAGE_MIMES.has(meta.mime)
        ? `${summary}. Too large to return inline (limit ${formatBytes(MAX_INLINE_IMAGE_BYTES)}).`
        : `${summary}. Not an inline-viewable image type.`;
    }
    const bytes = Buffer.from(await new Response(asset.body).arrayBuffer());
    return { content: [{ type: "text", text: summary }, { type: "image", data: bytes.toString("base64"), mimeType: meta.mime }] };
  });
}
