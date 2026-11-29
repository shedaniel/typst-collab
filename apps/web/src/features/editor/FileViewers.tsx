import { useEffect, useState } from "react";
import { Download, FileQuestion, Upload } from "lucide-react";
import { basename, extname, isFontPath, type TreeEntry } from "@typst-collab/shared";
import { assetUrl } from "~/lib/api";
import { formatBytes } from "~/lib/time";
import { downloadUrl } from "~/lib/download";
import { fontFacesForAsset, type FontFace } from "~/lib/fontInfo";
import { isImagePath } from "~/lib/tree";
import { reuploadAsset, useIsMissing, useMissingAssets } from "~/features/assets/missing";

export function AssetViewer({ projectId, entry }: { projectId: string; entry: TreeEntry }) {
  if (isImagePath(entry.path)) return <ImageViewer projectId={projectId} entry={entry} />;
  if (isFontPath(entry.path)) return <FontViewer projectId={projectId} entry={entry} />;
  return (
    <Placeholder title={basename(entry.path)} detail={`${extname(entry.path).toUpperCase() || "Binary"} file, ${formatBytes(entry.size ?? 0)}`}>
      <button type="button" className="btn" onClick={() => downloadUrl(assetUrl(projectId, entry.path), basename(entry.path))}><Download size={15} /> Download</button>
    </Placeholder>
  );
}

function ImageViewer({ projectId, entry }: { projectId: string; entry: TreeEntry }) {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [actual, setActual] = useState(false);
  const [broken, setBroken] = useState(false);
  const missing = useIsMissing(entry.path);
  const busy = useMissingAssets((s) => s.busy.has(entry.path));
  const url = `${assetUrl(projectId, entry.path)}?v=${entry.updatedAt ?? 0}`;
  useEffect(() => { setNatural(null); setBroken(false); }, [url]);
  if (missing || broken) {
    return (
      <Placeholder title={basename(entry.path)} detail="Content missing from storage. Re-upload to restore it; the path stays the same, so documents that use it keep working.">
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => reuploadAsset(projectId, entry.path)}><Upload size={15} /> Re-upload…</button>
      </Placeholder>
    );
  }
  return (
    <div className="viewer">
      <div className={`viewer__stage${actual ? " is-actual" : ""}`}>
        <img
          src={url} alt={basename(entry.path)} className="viewer__img" draggable={false}
          onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          onClick={() => setActual((a) => !a)}
          onError={() => setBroken(true)}
        />
      </div>
      <div className="viewer__bar">
        <span className="viewer__name">{basename(entry.path)}</span>
        <span className="viewer__meta tnum">{natural ? `${natural.w} × ${natural.h}px · ` : ""}{formatBytes(entry.size ?? 0)}</span>
        <code className="viewer__use">#image("{entry.path}")</code>
        <button type="button" className="btn btn--sm" onClick={() => setActual((a) => !a)}>{actual ? "Fit to window" : "Actual size"}</button>
      </div>
    </div>
  );
}

function FontViewer({ projectId, entry }: { projectId: string; entry: TreeEntry }) {
  const [faces, setFaces] = useState<FontFace[] | null>(null);
  const url = assetUrl(projectId, entry.path);
  const family = `tc-preview-${entry.path.replace(/\W/g, "")}-${entry.updatedAt ?? 0}`;
  useEffect(() => {
    let live = true;
    void fontFacesForAsset(url, `${entry.path}:${entry.updatedAt ?? 0}:${entry.size ?? 0}`).then((f) => live && setFaces(f));
    const face = new FontFace(family, `url(${url})`);
    void face.load().then((f) => document.fonts.add(f)).catch(() => undefined);
    return () => { live = false; };
  }, [url, family, entry.path, entry.updatedAt, entry.size]);

  return (
    <div className="viewer viewer--font">
      <div className="fontview" style={{ fontFamily: `"${family}", var(--font-serif)` }}>
        <div className="fontview__big" aria-hidden="true">Aa</div>
        <p className="fontview__line">The quick brown fox jumps over the lazy dog</p>
        <p className="fontview__line fontview__line--sm">ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 &amp;?!</p>
      </div>
      <div className="viewer__bar">
        <span className="viewer__name">{faces?.[0]?.family ?? basename(entry.path)}</span>
        <span className="viewer__meta">{faces?.map((f) => f.style).join(", ")} · {formatBytes(entry.size ?? 0)}</span>
        <code className="viewer__use">#set text(font: "{faces?.[0]?.family ?? "…"}")</code>
      </div>
    </div>
  );
}

export function Placeholder({ title, detail, children }: { title: string; detail?: string; children?: React.ReactNode }) {
  return (
    <div className="placeholder">
      <FileQuestion size={28} strokeWidth={1.4} className="placeholder__icon" />
      <h3 className="placeholder__title">{title}</h3>
      {detail && <p className="placeholder__detail">{detail}</p>}
      {children}
    </div>
  );
}
