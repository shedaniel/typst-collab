export const ROOT_URI = "file:///project/";

export const pathToUri = (path: string) => ROOT_URI + path.split("/").map(encodeURIComponent).join("/");

/** Returns the project path for a document URI, or null for files outside the project (e.g. packages). */
export function uriToPath(uri: string): string | null {
  if (!uri.startsWith(ROOT_URI)) return null;
  try { return uri.slice(ROOT_URI.length).split("/").map(decodeURIComponent).join("/"); } catch { return null; }
}
