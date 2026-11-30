import { useCan } from "~/features/auth/access";
import { VIEW_ONLY_HINT } from "~/features/auth/menuGate";
import { useEffect, useRef, useState } from "react";
import { ChevronRight, Plus, Trash2 } from "lucide-react";
import { basename, FONT_EXTENSIONS, extname, isFontPath, type TreeEntry } from "@typst-collab/shared";
import { assetUrl } from "~/lib/api";
import { fontFacesForAsset, parseFontFaces, type FontFace } from "~/lib/fontInfo";
import { toast } from "~/lib/toasts";
import { Tip } from "~/ui/Tooltip";
import { AvailableFonts } from "~/features/fonts/AvailableFonts";
import { deletePath } from "./fileOps";
import { FileCard } from "./FileCard";
import { HoverCard } from "~/ui/HoverCard";
import { uploadFiles } from "./uploads";

interface Props { projectId: string; entries: TreeEntry[] }

/** Custom fonts live in fonts/. Listing family names makes `#set text(font: "...")` discoverable. */
export function FontsSection({ projectId, entries }: Props) {
  const fonts = entries.filter((e) => e.type === "asset" && isFontPath(e.path));
  const [open, setOpen] = useState(true);
  const pick = useRef<HTMLInputElement>(null);
  const { canEdit } = useCan();

  const add = async (files: File[]) => {
    const ok: File[] = [];
    for (const f of files) {
      if (!FONT_EXTENSIONS.has(extname(f.name))) { toast.error(`“${f.name}” isn’t a font`, "Use .ttf, .otf or .ttc files."); continue; }
      if (parseFontFaces(await f.arrayBuffer()).length === 0) { toast.error(`“${f.name}” couldn’t be read`, "The file doesn’t look like a valid font."); continue; }
      ok.push(f);
    }
    if (!ok.length) return;
    const taken = new Set(entries.map((e) => e.path));
    const written = await uploadFiles(projectId, ok.map((file) => ({ file, path: `fonts/${file.name}` })), taken);
    if (written.length) toast.success(`Added ${written.length} font file${written.length > 1 ? "s" : ""}`, "The preview reloads fonts automatically.");
  };

  return (
    <section className="fonts">
      <div className="fonts__head">
        <button type="button" className="fonts__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronRight size={13} className={open ? "is-open" : ""} />
          <h2 className="panel-title">Fonts</h2>
          {fonts.length > 0 && <span className="badge">{fonts.length}</span>}
        </button>
        <Tip label={canEdit ? "Add fonts" : "Add fonts"} desc={canEdit ? undefined : VIEW_ONLY_HINT}><button type="button" className="icon-btn icon-btn--sm" aria-label="Add fonts" disabled={!canEdit} onClick={() => pick.current?.click()}><Plus size={15} /></button></Tip>
        <input ref={pick} type="file" hidden multiple accept=".ttf,.otf,.ttc" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; void add(f); }} />
      </div>
      {open && (
        fonts.length === 0 ? (
          canEdit
            ? <button type="button" className="fonts__empty" onClick={() => pick.current?.click()}>Drop a .ttf or .otf here to use it in your document.</button>
            : <p className="fonts__empty">This project has no custom fonts.</p>
        ) : (
          <ul className="fonts__list">
            {fonts.map((f) => <FontRow key={f.path} projectId={projectId} entry={f} />)}
          </ul>
        )
      )}
      {open && <AvailableFonts projectFonts={fonts} projectId={projectId} />}
    </section>
  );
}

function FontRow({ projectId, entry }: { projectId: string; entry: TreeEntry }) {
  const [faces, setFaces] = useState<FontFace[] | null>(null);
  useEffect(() => {
    let live = true;
    const hash = `${entry.path}:${entry.updatedAt ?? 0}:${entry.size ?? 0}`;
    void fontFacesForAsset(assetUrl(projectId, entry.path), hash).then((f) => live && setFaces(f));
    return () => { live = false; };
  }, [projectId, entry.path, entry.updatedAt, entry.size]);

  return (
    <HoverCard placement="right-start" content={<FileCard projectId={projectId} entry={entry} isMain={false} viewers={[]} />}>
    <li className="frow">
      <div className="frow__text">
        <div className="frow__family" title={faces?.map((f) => `${f.family} ${f.style}`).join("\n")}>
          {faces === null ? <span className="skeleton frow__skel" /> : faces.length ? faces[0]!.family : basename(entry.path)}
        </div>
        <div className="frow__style">{faces?.length ? (faces.length > 1 ? `${faces.length} faces` : faces[0]!.style) : ""}<span className="frow__file">{basename(entry.path)}</span></div>
      </div>
      <Tip label="Remove font"><button type="button" className="icon-btn icon-btn--sm frow__rm" aria-label={`Remove ${basename(entry.path)}`} onClick={() => void deletePath(projectId, entry.path, false)}><Trash2 size={14} /></button></Tip>
    </li>
    </HoverCard>
  );
}
