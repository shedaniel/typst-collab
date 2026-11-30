/**
 * The ONE place that says what every MCP tool does to a project. `defineTool` refuses to register a tool that is not listed here, and a
 * test generates its table from the live tool registry, so a new tool cannot ship without a decision.
 *
 *  - `read`: never changes anything (reading, listing, compiling/rendering, exporting a link).
 *  - `write`: changes projects, files, assets, versions or comments. Read-only API tokens do not even see these tools, and a call is
 *    refused centrally if one gets through.
 */
export type ToolAccess = "read" | "write";

export const TOOL_ACCESS = {
  // projects
  list_projects: "read", get_project: "read", create_project: "write", rename_project: "write", delete_project: "write", set_main_file: "write",
  // files
  list_files: "read", read_file: "read", search: "read", write_file: "write", edit_file: "write", create_directory: "write", move_path: "write", delete_path: "write",
  replace_lines: "write", insert_text: "write", move_lines: "write",
  // assets
  list_assets: "read", read_asset: "read", upload_asset: "write",
  // compile / document
  compile: "read", render_page: "read", export_pdf: "read", locate: "read", document_outline: "read",
  // versions
  list_versions: "read", create_version: "write", restore_version: "write",
  // review
  list_comments: "read", get_activity: "read", add_comment: "write", reply_to_comment: "write", resolve_comment: "write", accept_suggestion: "write", reanchor_comment: "write",
  // own changes
  list_my_changes: "read", undo_my_changes: "write",
} as const satisfies Record<string, ToolAccess>;

export type ToolName = keyof typeof TOOL_ACCESS;
export const toolAccess = (name: string): ToolAccess | undefined => (TOOL_ACCESS as Record<string, ToolAccess>)[name];
