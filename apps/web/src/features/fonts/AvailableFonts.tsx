import { useEffect, useMemo, useState } from "react";
import { ChevronRight, Search } from "lucide-react";
import type { TreeEntry } from "@typst-collab/shared";
import { assetUrl } from "~/lib/api";
import { fontFacesForAsset } from "~/lib/fontInfo";
import { editorBridge } from "~/features/editor/bridge";
import { insertAtCursor } from "~/features/editor/extensions/commands";
import { toast } from "~/lib/toasts";
import { getFontPack, groupFamilies, type FamilyGroup } from "./fontPack";

/** Searchable list of every family Typst can use here: the bundled pack plus this project's uploads. Click to insert. */
export function AvailableFonts({ projectFonts, projectId }: { projectFonts: TreeEntry[]; projectId: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [pack, setPack] = useState<FamilyGroup[] | null>(null);
  const [own, setOwn] = useState<FamilyGroup[]>([]);

  useEffect(() => {
    if (!open || pack) return;
    let live = true;
    void getFontPack().then((p) => live && setPack(groupFamilies(p.fonts, "pack")));
    return () => { live = false; };
  }, [open, pack]);

  const ownKey = projectFonts.map((f) => `${f.path}:${f.updatedAt}`).join("|");
  useEffect(() => {
    if (!open) return;
    let live = true;
    void Promise.all(projectFonts.map((f) => fontFacesForAsset(assetUrl(projectId, f.path), `${f.path}:${f.updatedAt ?? 0}:${f.size ?? 0}`)))
      .then((all) => live && setOwn(groupFamilies(all.flat(), "project")));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ownKey, projectId]);

  const list = useMemo(() => {
    const seen = new Set<string>();
    const all = [...own, ...(pack ?? [])].filter((g) => (seen.has(g.family) ? false : (seen.add(g.family), true)));
    const q = query.trim().toLowerCase();
    return q ? all.filter((g) => g.family.toLowerCase().includes(q)) : all;
  }, [own, pack, query]);

  const insert = (family: string) => {
    const v = editorBridge.view;
    if (!v) { toast.info("Open a file first", "Fonts are inserted at the cursor."); return; }
    insertAtCursor(v, `#set text(font: "${family}")`);
  };

  return (
    <div className="avfonts">
      <button type="button" className="avfonts__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={13} className={open ? "is-open" : ""} /> Available fonts
      </button>
      {open && (
        <>
          <label className="avfonts__search"><Search size={13} aria-hidden="true" /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search families" aria-label="Search fonts" spellCheck={false} /></label>
          <ul className="avfonts__list">
            {!pack && <li className="avfonts__note">Loading the font list…</li>}
            {pack && list.length === 0 && <li className="avfonts__note">No family called “{query}”.</li>}
            {list.map((g) => (
              <li key={g.family}>
                <button type="button" className="avfonts__item" onClick={() => insert(g.family)} title={`Insert #set text(font: "${g.family}")`}>
                  <span className="avfonts__family">{g.family}</span>
                  <span className="avfonts__meta">{g.source === "project" ? "yours · " : ""}{g.styles.length} {g.styles.length === 1 ? "style" : "styles"}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
