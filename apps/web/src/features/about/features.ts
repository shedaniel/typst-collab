/** What the About dialog showcases. Add an entry here; only list what exists in the app. */
export type ArtKey =
  | "completion" | "toolbar" | "writing" | "palette"
  | "coedit" | "presence" | "follow" | "versions"
  | "stale" | "navigate" | "assets" | "export" | "templates"
  | "tools" | "connect" | "compose" | "private";

export interface Feature { title: string; text: string; art: ArtKey }
export interface FeatureGroup { id: string; title: string; items: Feature[] }

export const GROUPS: FeatureGroup[] = [
  { id: "write", title: "Write", items: [
    { art: "completion", title: "IDE-grade editing", text: "Completion, hover docs, diagnostics, rename and formatting from tinymist, plus snippets, smart pairing and a vim mode." },
    { art: "toolbar", title: "A toolbar that knows Typst", text: "Bold or math at the caret, and dialogs for tables, figures, equations (with LaTeX conversion) and citations that edit what is already there." },
    { art: "writing", title: "Spelling and word count", text: "Prose-aware spell check in eight languages with a shared project dictionary, and a word counter with per-file exclusions." },
    { art: "palette", title: "Keyboard first", text: "Command palette, file and symbol switcher, and shortcuts you can rebind, with conflict warnings." },
  ] },
  { id: "collaborate", title: "Collaborate", items: [
    { art: "coedit", title: "Live co-editing", text: "Everyone types in the same file at once. A Saved or Syncing indicator shows when changes have landed." },
    { art: "presence", title: "Who is here", text: "Avatars with names, the file each person has open, and the address they connect from." },
    { art: "follow", title: "Follow a collaborator", text: "Click an avatar and your editor tracks their file and cursor, until you press Esc." },
    { art: "versions", title: "Version history", text: "Automatic and named snapshots, a side-by-side diff against the present, and one-click restore." },
  ] },
  { id: "output", title: "Preview and output", items: [
    { art: "stale", title: "Incremental preview", text: "Typst runs in your browser through WebAssembly. Errors float over the page while it keeps the last good render." },
    { art: "navigate", title: "A page you can navigate", text: "Click links and references to jump and back again, follow the cursor, fit width or page, two-page spread." },
    { art: "assets", title: "Assets, fonts and packages", text: "Drop images and fonts into the project. A bundled font pack, and @preview packages through a cached proxy." },
    { art: "export", title: "Export, templates and import", text: "PDF, PNG or a ZIP of the project. Start from article, CV or slides templates, or import an existing ZIP." },
  ] },
  { id: "agents", title: "Agents", items: [
    { art: "tools", title: "An MCP server built in", text: "Agents read and edit files, compile, and render pages as images, writing into the live document next to you." },
    { art: "connect", title: "Connect in one line", text: "A dialog gives ready-to-paste setup for Claude Code, Claude Desktop and Cursor." },
  ] },
  { id: "self", title: "Self-hosting", items: [
    { art: "compose", title: "One Docker Compose file", text: "The app and MinIO for S3-compatible file storage. docker compose up and you are running." },
    { art: "private", title: "Yours alone", text: "No accounts to manage and no external services at runtime. Fonts, packages and spell dictionaries are served from your machine." },
  ] },
];

export const BADGES = [
  { icon: "users", label: "Real-time co-editing" },
  { icon: "braces", label: "Language-server intelligence" },
  { icon: "zap", label: "Live WASM preview" },
  { icon: "bot", label: "MCP for AI agents" },
  { icon: "server", label: "Self-hosted, no accounts" },
] as const;
