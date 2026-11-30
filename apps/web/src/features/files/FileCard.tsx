import { useEffect } from "react";
import { basename, extname, isFontPath, type TreeEntry } from "@typst-collab/shared";
import { assetUrl } from "~/lib/api";
import { absoluteTime, formatBytes } from "~/lib/time";
import { isImagePath } from "~/lib/tree";
import { Avatar } from "~/ui/Avatar";
import { useIsMissing } from "~/features/assets/missing";
import type { Collaborator } from "~/features/collab/hooks";

interface Props { projectId: string; entry: TreeEntry; isMain: boolean; viewers: Collaborator[] }

/** Hover card for a tree entry: path, type, size, who has it open; a thumbnail for images and a specimen for fonts. */
export function FileCard({ projectId, entry, isMain, viewers }: Props) {
  const family = `tc-spec-${entry.path.replace(/\W/g, "")}-${entry.updatedAt ?? 0}`;
  const missing = useIsMissing(entry.path);
  const font = entry.type === "asset" && isFontPath(entry.path);
  useEffect(() => {
    if (!font) return;
    let live = true;
    const face = new FontFace(family, `url(${assetUrl(projectId, entry.path)})`);
    void face.load().then((f) => { if (live) document.fonts.add(f); }).catch(() => undefined);
    return () => { live = false; };
  }, [font, family, projectId, entry.path]);

  const kind = entry.type === "asset" ? (extname(entry.path).toUpperCase() || "Binary") + " asset" : extname(entry.path) === "typ" ? "Typst source" : extname(entry.path) === "md" ? "Markdown note" : extname(entry.path) === "txt" ? "Text note" : "Text file";
  return (
    <div className="hcard__body">
      <div className="hcard__title">{basename(entry.path)}</div>
      {entry.type === "asset" && isImagePath(entry.path) && !missing && <img className="hcard__thumb" src={assetUrl(projectId, entry.path)} alt="" loading="lazy" />}
      {missing && <div className="hcard__warn">Content missing from storage. Re-upload to restore.</div>}
      {font && !missing && <div className="hcard__specimen" style={{ fontFamily: `"${family}", var(--font-serif)` }}>Sphinx of black quartz, judge my vow. 0123456789</div>}
      <dl className="hcard__meta">
        <dt>Path</dt><dd>{entry.path}</dd>
        <dt>Type</dt><dd>{kind}{isMain ? " · main file" : ""}</dd>
        {entry.size != null && <><dt>Size</dt><dd className="tnum">{formatBytes(entry.size)}</dd></>}
        {entry.updatedAt != null && <><dt>Changed</dt><dd>{absoluteTime(entry.updatedAt)}</dd></>}
        {viewers.length > 0 && <><dt>Open by</dt><dd className="hcard__viewers">{viewers.slice(0, 4).map((v) => <span key={v.clientId} className="hcard__viewer"><Avatar identity={v.user} size={14} live />{v.user.name}</span>)}</dd></>}
      </dl>
    </div>
  );
}
