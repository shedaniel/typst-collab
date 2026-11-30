type Json = Record<string, unknown>;

/** Applied only when the client did not choose a value itself. */
const DEFAULTS: Json = {
  formatterMode: "typstyle",
  formatterPrintWidth: 100,
  semanticTokens: "enable",
  // The browser editor cannot execute `editor.action.triggerSuggest`, so placeholder-triggered completion is pointless.
  completion: { triggerOnSnippetPlaceholders: false, symbol: "step", postfix: true },
  lint: { enabled: true, when: "onType" },
};

function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Recursive merge where `over` wins; arrays and scalars are replaced. */
export function deepMerge(base: Json, over: Json): Json {
  const out: Json = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isObject(v) && isObject(out[k]) ? deepMerge(out[k] as Json, v) : v;
  return out;
}

/**
 * Settings for tinymist: server defaults < client choices < non-negotiable server settings (the workspace
 * root/fonts of the leased directory, no background PDF export which would only burn CPU, compile status).
 */
/** Client settings accepted when the server is confined (accounts mode): formatting/completion/lint preferences only. */
const CLIENT_SETTING_KEYS = ["formatterMode", "formatterPrintWidth", "formatterIndentSize", "formatterProseWrap", "semanticTokens", "completion", "lint"];

export function tinymistSettings(workspaceDir: string, fromClient: unknown, fontDir?: string | null, confine = false): Json {
  let client = isObject(fromClient) ? fromClient : {};
  // `typstExtraArgs` (--root /), extra font/package paths, output paths ... would let a client reach beyond its project directory
  if (confine) client = Object.fromEntries(Object.entries(client).filter(([k]) => CLIENT_SETTING_KEYS.includes(k)));
  return deepMerge(deepMerge(DEFAULTS, client), {
    // The bridge waits for the first `tinymist/compileStatus` after pinning the main file (see bridge.ts).
    compileStatus: "enable",
    exportPdf: "never",
    rootPath: workspaceDir,
    // Project fonts first (they win over the font pack), then the server-wide pack (same set `typst compile` uses).
    fontPaths: fontDir ? [`${workspaceDir}/fonts`, fontDir] : [`${workspaceDir}/fonts`],
    projectResolution: "singleFile",
    preview: { background: { enabled: false } },
  });
}
