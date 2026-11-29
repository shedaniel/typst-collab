import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { announce, defineTool, formatTree, isoTime, PROJECT_ARG, resolveProject, ToolError, type McpDeps } from "./helpers";

export function registerProjectTools(server: McpServer, deps: McpDeps): void {
  const { store } = deps.ctx;
  const templates = store.listTemplates();

  defineTool(server, "list_projects", {
    title: "List projects",
    description: "List all Typst projects (id, name, main file, file count, last update). Call this first to discover what exists. Every other tool takes `project` as an id or exact name.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => {
    const projects = await store.listProjects();
    if (projects.length === 0) return "No projects yet. Create one with create_project.";
    return projects
      .map((p) => `${p.id}  "${p.name}"  main=${p.mainFile}  files=${p.fileCount}  updated=${isoTime(p.updatedAt)}${p.lastEditor ? `  by=${p.lastEditor.name}` : ""}`)
      .join("\n");
  });

  defineTool(server, "create_project", {
    title: "Create project",
    description:
      "Create a new project. Without `template` it starts with an empty `main.typ`; with one it is pre-filled with a working starter document" +
      (templates.length ? ` (available: ${templates.map((t) => `\`${t.id}\``).join(", ")}).` : "."),
    inputSchema: {
      name: z.string().min(1).max(120).describe("Display name of the project."),
      template: z.string().optional().describe("Template id, see this tool's description."),
    },
  }, async ({ name, template }) => {
    if (template && !templates.some((t) => t.id === template)) {
      throw new ToolError(`Unknown template "${template}". Available: ${templates.map((t) => t.id).join(", ") || "(none)"}`);
    }
    const project = await store.createProject({ name, templateId: template, creator: deps.actor });
    announce(deps, project.id, project.mainFile);
    return `Created project "${project.name}" (id ${project.id}), main file ${project.mainFile}.\n${formatTree(await store.tree(project.id), { mainFile: project.mainFile })}`;
  });

  defineTool(server, "get_project", {
    title: "Get project",
    description: "Show a project's name, id, main file (the entry point that is compiled) and its complete file tree with sizes. Assets (binary files) are marked `asset`.",
    inputSchema: { project: z.string().describe(PROJECT_ARG) },
    annotations: { readOnlyHint: true },
  }, async ({ project }) => {
    const p = await resolveProject(deps.ctx, project);
    return `"${p.name}" (id ${p.id})  main=${p.mainFile}  updated=${isoTime(p.updatedAt)}\n${formatTree(await store.tree(p.id), { mainFile: p.mainFile })}`;
  });

  defineTool(server, "rename_project", {
    title: "Rename project",
    description: "Change the display name of a project (the id stays the same).",
    inputSchema: { project: z.string().describe(PROJECT_ARG), name: z.string().min(1).max(120).describe("New name.") },
    annotations: { idempotentHint: true },
  }, async ({ project, name }) => {
    const p = await resolveProject(deps.ctx, project);
    const renamed = await store.renameProject(p.id, name);
    return `Renamed "${p.name}" to "${renamed.name}" (id ${p.id}).`;
  });

  defineTool(server, "delete_project", {
    title: "Delete project",
    description: "Permanently delete a project with all files, assets and version history. Cannot be undone; people currently editing it lose their work. Requires `confirm: true`.",
    inputSchema: { project: z.string().describe(PROJECT_ARG), confirm: z.boolean().describe("Must be true.") },
    annotations: { destructiveHint: true },
  }, async ({ project, confirm }) => {
    const p = await resolveProject(deps.ctx, project);
    if (!confirm) throw new ToolError(`Not deleted: pass confirm=true to permanently delete "${p.name}" (${p.id}).`);
    await store.deleteProject(p.id);
    return `Deleted project "${p.name}" (id ${p.id}).`;
  });

  defineTool(server, "set_main_file", {
    title: "Set main file",
    description: "Choose which `.typ` file is the entry point for compiling, previewing and PDF export (default `main.typ`). The file must exist.",
    inputSchema: { project: z.string().describe(PROJECT_ARG), path: z.string().describe("Path of an existing .typ file, e.g. `report.typ`.") },
    annotations: { idempotentHint: true },
  }, async ({ project, path }) => {
    const p = await resolveProject(deps.ctx, project);
    if ((await store.readText(p.id, path)) === null) throw new ToolError(`"${path}" does not exist in "${p.name}". Use list_files to see what is there.`);
    await store.setMainFile(p.id, path);
    announce(deps, p.id, path);
    return `Main file of "${p.name}" is now ${path}.`;
  });

  defineTool(server, "list_versions", {
    title: "List versions",
    description: "List saved snapshots of a project, newest first (automatic ones every few minutes of activity, manual ones, `pre-restore` safety copies, `import`, and `agent` baselines taken right before an agent's editing session started; restoring an `agent` baseline undoes that session).",
    inputSchema: { project: z.string().describe(PROJECT_ARG) },
    annotations: { readOnlyHint: true },
  }, async ({ project }) => {
    const p = await resolveProject(deps.ctx, project);
    const versions = await store.listVersions(p.id);
    if (versions.length === 0) return "No versions yet.";
    return versions
      .slice(0, 50)
      .map((v) => `${v.id}  ${isoTime(v.createdAt)}  ${v.kind}${v.label ? `  "${v.label}"` : ""}  files=${v.fileCount} assets=${v.assetCount}${v.author ? `  by=${v.author.name}` : ""}`)
      .join("\n") + (versions.length > 50 ? `\n… ${versions.length - 50} older versions` : "");
  });

  defineTool(server, "create_version", {
    title: "Create version",
    description: "Save a named snapshot of the whole project that can be restored later. Do this before large rewrites.",
    inputSchema: { project: z.string().describe(PROJECT_ARG), label: z.string().max(120).optional().describe("Short description, e.g. `before restructuring chapters`.") },
  }, async ({ project, label }) => {
    const p = await resolveProject(deps.ctx, project);
    const v = await store.createVersion(p.id, { label, kind: "manual", author: deps.actor });
    return `Saved version ${v.id}${v.label ? ` "${v.label}"` : ""} of "${p.name}" (${v.fileCount} text files, ${v.assetCount} assets).`;
  });

  defineTool(server, "restore_version", {
    title: "Restore version",
    description: "Roll the project back to a saved version. The current state is saved first as a `pre-restore` version, so this can itself be undone. Live collaborators see the content change immediately.",
    inputSchema: { project: z.string().describe(PROJECT_ARG), versionId: z.string().describe("Id from list_versions.") },
    annotations: { destructiveHint: true },
  }, async ({ project, versionId }) => {
    const p = await resolveProject(deps.ctx, project);
    if (!(await store.getVersion(p.id, versionId))) throw new ToolError(`No version "${versionId}" in "${p.name}". Use list_versions.`);
    await store.restoreVersion(p.id, versionId, deps.actor);
    announce(deps, p.id);
    return `Restored "${p.name}" to version ${versionId}. The previous state was saved as a pre-restore version.`;
  });
}
