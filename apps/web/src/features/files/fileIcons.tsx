import { File, FileCode2, FileImage, FileSpreadsheet, FileText, FileType2, FileJson, BookOpen, NotebookPen, NotepadText, Braces, Settings2, Palette, Globe, ScrollText, Sigma } from "lucide-react";
import { extname } from "@typst-collab/shared";

const props = { size: 15, strokeWidth: 1.6 } as const;

/** Icon + tint per file kind; the tint is a CSS var so themes can retune it. */
export function FileIcon({ path, className }: { path: string; className?: string }) {
  const ext = extname(path);
  const cls = `ficon ${className ?? ""}`;
  switch (ext) {
    case "typ": case "typc": return <FileText {...props} className={`${cls} ficon--typ`} />;
    case "md": case "markdown": return <NotebookPen {...props} className={`${cls} ficon--note`} />;
    case "txt": return <NotepadText {...props} className={`${cls} ficon--note`} />;
    case "log": return <ScrollText {...props} className={`${cls} ficon--data`} />;
    case "ini": case "cfg": return <Settings2 {...props} className={`${cls} ficon--data`} />;
    case "tex": return <Sigma {...props} className={`${cls} ficon--data`} />;
    case "bib": return <BookOpen {...props} className={`${cls} ficon--bib`} />;
    case "json": case "jsonc": return <Braces {...props} className={`${cls} ficon--data`} />;
    case "yml": case "yaml": case "toml": case "xml": case "csl": return <FileJson {...props} className={`${cls} ficon--data`} />;
    case "csv": case "tsv": return <FileSpreadsheet {...props} className={`${cls} ficon--data`} />;
    case "png": case "jpg": case "jpeg": case "gif": case "webp": case "svg": case "avif": case "bmp": case "ico": return <FileImage {...props} className={`${cls} ficon--img`} />;
    case "ttf": case "otf": case "ttc": return <FileType2 {...props} className={`${cls} ficon--font`} />;
    case "html": return <Globe {...props} className={`${cls} ficon--data`} />;
    case "css": return <Palette {...props} className={`${cls} ficon--data`} />;
    default: return <File {...props} className={cls} />;
  }
}
