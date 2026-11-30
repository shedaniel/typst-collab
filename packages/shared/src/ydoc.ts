import type * as Y from "yjs";
import type { AssetMeta } from "./types";

/**
 * Yjs document layout (ONE Y.Doc PER PROJECT, room name = projectId):
 *
 *   doc.getMap<Y.Text>("files")      path -> Y.Text           collaborative text files (see isTextPath)
 *   doc.getMap<AssetMeta>("assets")  path -> AssetMeta (plain JSON object, replaced wholesale)
 *   doc.getMap<true>("dirs")         path -> true             explicit (possibly empty) directories
 *   doc.getMap<unknown>("meta")      "mainFile": string       entry point for compilation (default "main.typ")
 *                                    "name": string           display name (mirrors SQL; SQL is authoritative for lists)
 *                                    "wordCountExclude": string[]   paths / globs left out of the word count (web UI); a `+` prefix brings a note (.md, .txt: out of the total by default) back in
 *                                    "spellLang": string      project spell-check language ("auto" or a code such as "en-gb")
 *                                    "reviewedSessions": string[]   baseline version ids of agent sessions marked reviewed (web review mode)
 *   doc.getArray<string>("dictionary")   words the whole team has added to the project dictionary (web UI)
 *
 * Transaction origins: server-side writes use origin "server" (REST/MCP), restores use "restore".
 */
export const YKEY = { files: "files", assets: "assets", dirs: "dirs", meta: "meta", dictionary: "dictionary" } as const;
export const DEFAULT_MAIN_FILE = "main.typ";

export const getFiles = (doc: Y.Doc) => doc.getMap<Y.Text>(YKEY.files);
export const getAssets = (doc: Y.Doc) => doc.getMap<AssetMeta>(YKEY.assets);
export const getDirs = (doc: Y.Doc) => doc.getMap<true>(YKEY.dirs);
export const getMeta = (doc: Y.Doc) => doc.getMap<unknown>(YKEY.meta);
export const getMainFile = (doc: Y.Doc): string => (getMeta(doc).get("mainFile") as string | undefined) ?? DEFAULT_MAIN_FILE;
export const getDictionary = (doc: Y.Doc) => doc.getArray<string>(YKEY.dictionary);
export const getReviewedSessions = (doc: Y.Doc): string[] => {
  const v = getMeta(doc).get("reviewedSessions");
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
};
export const getWordCountExclude = (doc: Y.Doc): string[] => {
  const v = getMeta(doc).get("wordCountExclude");
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
};
