import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { TemplateSummary } from "@typst-collab/shared";

export interface Template { summary: TemplateSummary; mainFile: string; files: Record<string, string> }

function walk(root: string, rel = ""): string[] {
  return readdirSync(join(root, rel)).flatMap((name) => {
    const r = rel ? `${rel}/${name}` : name;
    return statSync(join(root, r)).isDirectory() ? walk(root, r) : [r];
  });
}

/** Built-in starters: one directory per template under ./templates with a meta.json and its text files. */
export function loadTemplates(dir = join(import.meta.dir, "templates")): Map<string, Template> {
  const out: { order: number; t: Template }[] = [];
  for (const id of readdirSync(dir)) {
    const root = join(dir, id);
    if (!statSync(root).isDirectory()) continue;
    const meta = JSON.parse(readFileSync(join(root, "meta.json"), "utf8")) as { name: string; description: string; category: string; mainFile?: string; order?: number };
    const files: Record<string, string> = {};
    for (const f of walk(root)) if (f !== "meta.json") files[f] = readFileSync(join(root, f), "utf8");
    out.push({ order: meta.order ?? 99, t: { summary: { id, name: meta.name, description: meta.description, category: meta.category }, mainFile: meta.mainFile ?? "main.typ", files } });
  }
  out.sort((a, b) => a.order - b.order || a.t.summary.name.localeCompare(b.t.summary.name));
  return new Map(out.map(({ t }) => [t.summary.id, t]));
}
