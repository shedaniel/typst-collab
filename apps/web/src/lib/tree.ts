import type { TreeEntry } from "@typst-collab/shared";
import { basename, dirname, extname, FONT_EXTENSIONS, IMAGE_EXTENSIONS } from "@typst-collab/shared";

export interface TreeNode {
  path: string;
  name: string;
  kind: "dir" | "file" | "asset";
  children: TreeNode[];
  entry?: TreeEntry;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Build a sorted directory tree (folders first, natural order) from flat entries. */
export function buildTree(entries: TreeEntry[]): TreeNode[] {
  const root: TreeNode = { path: "", name: "", kind: "dir", children: [] };
  const dirs = new Map<string, TreeNode>([["", root]]);

  const ensureDir = (path: string): TreeNode => {
    const hit = dirs.get(path);
    if (hit) return hit;
    const node: TreeNode = { path, name: basename(path), kind: "dir", children: [] };
    dirs.set(path, node);
    ensureDir(dirname(path)).children.push(node);
    return node;
  };

  for (const e of entries) {
    if (e.type === "dir") { ensureDir(e.path); continue; }
    ensureDir(dirname(e.path)).children.push({ path: e.path, name: basename(e.path), kind: e.type, children: [], entry: e });
  }
  const sort = (n: TreeNode) => {
    n.children.sort((a, b) => (a.kind === "dir" ? 0 : 1) - (b.kind === "dir" ? 0 : 1) || collator.compare(a.name, b.name));
    n.children.forEach(sort);
  };
  sort(root);
  return root.children;
}

export const isImagePath = (p: string) => IMAGE_EXTENSIONS.has(extname(p));
export const isFontFile = (p: string) => FONT_EXTENSIONS.has(extname(p));

/** "name.png" -> "name 2.png" style de-duplication against existing paths. */
export function uniquePath(path: string, taken: Set<string>): string {
  if (!taken.has(path)) return path;
  const dir = dirname(path), base = basename(path);
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base, ext = dot > 0 ? base.slice(dot) : "";
  for (let i = 2; i < 1000; i++) {
    const cand = `${dir ? dir + "/" : ""}${stem}-${i}${ext}`;
    if (!taken.has(cand)) return cand;
  }
  return path;
}
