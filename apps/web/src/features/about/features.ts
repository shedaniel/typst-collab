/** What the About dialog showcases. Add an entry here; only list what exists in the app. */
export type ArtKey =
  | "completion" | "toolbar" | "math" | "paste" | "bib" | "structure" | "writing" | "find"
  | "coedit" | "presence" | "follow" | "comments" | "authorship" | "activity" | "versions"
  | "stale" | "source" | "ptools" | "export" | "assets" | "templates"
  | "tools" | "connect" | "snapshots" | "review" | "agentAuthors"
  | "compose" | "tailnet" | "private" | "update";

export interface Feature { title: string; text: string; art: ArtKey }
/** `hidden` groups are kept in the data but not rendered until what they describe ships. */
export interface FeatureGroup { id: string; title: string; items: Feature[]; hidden?: boolean }

export const GROUPS: FeatureGroup[] = [
  { id: "write", title: "Write", items: [
    { art: "completion", title: "IDE-grade editing", text: "Completion, hover docs, diagnostics and quick fixes from tinymist. Go to definition works on labels and citations, with rename, find references and an Alt-F12 peek." },
    { art: "toolbar", title: "A toolbar that knows Typst", text: "Bold, lists and math at the caret, and dialogs that edit what is already there: tables (paste a CSV), figures, and equations with LaTeX conversion." },
    { art: "math", title: "Math and symbols", text: "A palette of symbols and equation templates with rendered previews, a LaTeX-to-Typst converter, and :name shortcuts for symbols and emoji." },
    { art: "paste", title: "Paste anything", text: "Web pages, Markdown and spreadsheet cells become Typst on paste: headings, lists, links, emphasis and tables." },
    { art: "bib", title: "Bibliography manager", text: "Add references by DOI, arXiv id or ISBN, edit entries in a form, see where each one is cited, and keep .bib or Hayagriva files tidy." },
    { art: "structure", title: "Navigate by structure", text: "An outline of headings, labels and figures. Drag a section to move it with its children. Scroll and cursor come back per tab, in the editor and the preview." },
    { art: "writing", title: "Spelling and word count", text: "Prose-aware spell check in eight languages with a shared project dictionary. The word counter splits words by author, per file or for the whole project." },
    { art: "find", title: "Find, palette, shortcuts", text: "Find and replace with a match count and regexp. A command palette, a file and symbol switcher, and shortcuts you can rebind, with conflict warnings." },
  ] },
  { id: "collaborate", title: "Collaborate", items: [
    { art: "coedit", title: "Live co-editing", text: "Everyone types in the same file at once, each with their own undo. A Saved or Syncing indicator shows when your changes have reached the server." },
    { art: "presence", title: "Who is here", text: "Avatars with names, the file each person has open, and the address they connect from." },
    { art: "follow", title: "Follow a collaborator", text: "Click an avatar and your editor tracks their file and cursor, until you press Esc." },
    { art: "comments", title: "Comments, suggestions, pins", text: "Anchor a comment to a passage, suggest a replacement that can be accepted in one click, or drop a pin on a spot. Threads stay attached as the text changes." },
    { art: "authorship", title: "Authorship colours", text: "Tint the text by who wrote it, people and agents alike, with a legend. Colours follow identity changes live." },
    { art: "activity", title: "Activity feed", text: "A running list of who edited, commented, restored or exported, with each agent session grouped into one entry." },
    { art: "versions", title: "Version history", text: "Automatic and named snapshots, a text diff against the present, a rendered page diff, and one-click restore." },
  ] },
  { id: "output", title: "Preview and output", items: [
    { art: "stale", title: "Live preview", text: "Typst runs in your browser through WebAssembly and recompiles as you type. Errors float over the page while it keeps the last good render." },
    { art: "source", title: "Click to source", text: "Click a page to land on its exact source, and the preview follows your cursor through the prose. Links and references jump and go back." },
    { art: "ptools", title: "Page tools", text: "Thumbnails, margin and baseline guides, rulers in your units, a two-page spread, and a full-screen presentation mode." },
    { art: "export", title: "Export dialog", text: "PDF with PDF/A or PDF/UA tagging and page ranges, PNG or SVG pages as a ZIP, or the whole project as a ZIP." },
    { art: "assets", title: "Fonts, assets, packages", text: "Drop images and fonts into the project. A font pack is bundled, and @preview packages come from Typst Universe through a cached proxy." },
    { art: "templates", title: "Templates and import", text: "Start from article, CV or slides, or import an existing project as a ZIP." },
  ] },
  { id: "agents", title: "Agents", items: [
    { art: "tools", title: "An MCP server built in", text: "37 tools: read and edit files by line or quote, compile and render pages as images, search, outline and locate, comments and versions." },
    { art: "connect", title: "Connect in one line", text: "A dialog gives ready-to-paste setup for Claude Code, Claude Desktop and Cursor." },
    { art: "snapshots", title: "A snapshot before every run", text: "An agent's first write opens a session and saves a Before version, so everything it changed is one restore away." },
    { art: "review", title: "Review what the agent did", text: "A drawer lists the agent's changes as hunks. Revert one, or undo the whole session." },
    { art: "agentAuthors", title: "Every agent is its own author", text: "Agents appear as separate authors with their own colour, name and an agent chip: in the legend, the word share and the activity feed." },
  ] },
  { id: "self", title: "Self-hosting", items: [
    { art: "compose", title: "Docker Compose, Coolify-ready", text: "The app and MinIO for S3-compatible storage. Run docker compose up, or point Coolify at the compose file: it publishes no host ports." },
    { art: "tailnet", title: "Tailscale-only edition", text: "A compose file with a Tailscale sidecar publishes nothing. Only devices on your tailnet reach the app, WebSockets and MCP included." },
    { art: "private", title: "Self-contained", text: "No external services at runtime. Fonts, packages and spell dictionaries are served from your own machine." },
    { art: "update", title: "New-version banner", text: "After a redeploy, open tabs show a Reload card instead of failing on a missing file. It waits for pending edits to sync before reloading." },
  ] },
  // Not rendered yet: accounts, roles and share links ship on their own branch; flip `hidden` and add the cards when they do.
  { id: "sharing", title: "Sharing and accounts", hidden: true, items: [] },
];

export const BADGES = [
  { icon: "users", label: "Real-time co-editing" },
  { icon: "braces", label: "Language-server editing" },
  { icon: "zap", label: "Live WASM preview" },
  { icon: "bot", label: "37 MCP tools for agents" },
  { icon: "history", label: "Versions with page diff" },
  { icon: "server", label: "Self-hosted, fonts included" },
] as const;
