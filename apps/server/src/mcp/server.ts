import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { guessMime, isTextPath, normalizePath } from "@typst-collab/shared";
import pkg from "../../package.json";
import { resolveProject, serverDeps, type McpDeps } from "./helpers";
import { registerAssetTools } from "./tools-assets";
import { registerChangeTools } from "./tools-changes";
import { registerCommentTools } from "./tools-comments";
import { registerCompileTools } from "./tools-compile";
import { registerDocumentTools } from "./tools-document";
import { registerFileTools } from "./tools-files";
import { registerLineTools } from "./tools-lines";
import { registerProjectTools } from "./tools-projects";
import { AUTHORING_TIPS, SERVER_INSTRUCTIONS } from "./tips";

const MAX_LISTED_RESOURCES = 500;

const decode = (v: string | string[] | undefined): string => decodeURIComponent(Array.isArray(v) ? v.join("/") : (v ?? ""));
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** One server per HTTP request (stateless mode); `deps.actor` is whoever sent that request. */
export function createMcpServer(deps: McpDeps): McpServer {
  const notes = [
    deps.scope === "read" ? "This API token is READ-ONLY: only reading tools are available (no edits, comments, uploads or version changes)." : "",
    deps.restrictedProject ? `This API token is restricted to the project "${deps.restrictedProject}": other projects do not exist for you, and projects cannot be created or deleted.` : "",
  ].filter(Boolean);
  const server = new McpServer({ name: "typst-collab", version: pkg.version }, { instructions: notes.length ? `${SERVER_INSTRUCTIONS}\n${notes.join("\n")}` : SERVER_INSTRUCTIONS });
  serverDeps.set(server, deps);

  registerProjectTools(server, deps);
  registerFileTools(server, deps);
  registerAssetTools(server, deps);
  registerCompileTools(server, deps);
  registerCommentTools(server, deps);
  registerLineTools(server, deps);
  registerDocumentTools(server, deps);
  registerChangeTools(server, deps);

  server.registerPrompt(
    "typst-authoring-tips",
    { title: "Typst authoring tips", description: "Cheat-sheet of Typst syntax, modes and common pitfalls. Read it before writing larger Typst documents." },
    () => ({ messages: [{ role: "user", content: { type: "text", text: AUTHORING_TIPS } }] }),
  );

  const { store } = deps.ctx;
  server.registerResource(
    "project-file",
    new ResourceTemplate("typst://{project}/{+path}", {
      list: async () => {
        const resources: { uri: string; name: string; mimeType: string }[] = [];
        for (const p of await store.listProjects()) {
          for (const e of await store.tree(p.id)) {
            if (e.type !== "file") continue;
            if (resources.length >= MAX_LISTED_RESOURCES) return { resources };
            resources.push({ uri: `typst://${p.id}/${encodePath(e.path)}`, name: `${p.name}/${e.path}`, mimeType: guessMime(e.path) });
          }
        }
        return { resources };
      },
    }),
    { title: "Project text file", description: "Source files of a project: typst://<project id or name>/<path>", mimeType: "text/plain" },
    async (uri, vars) => {
      const p = await resolveProject(deps.ctx, decode(vars.project));
      const path = normalizePath(decode(vars.path));
      const text = isTextPath(path) ? await store.readText(p.id, path) : null;
      if (text === null) throw new Error(`"${path}" is not a text file of "${p.name}"`);
      return { contents: [{ uri: uri.href, mimeType: guessMime(path), text }] };
    },
  );

  return server;
}
