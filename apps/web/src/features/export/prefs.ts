export type ExportFormat = "pdf" | "png" | "svg";

/** Last choices in the export dialog, remembered per project in this browser. */
export interface ExportPrefs {
  format: ExportFormat;
  /** "" = Typst's default (PDF 1.7) */
  standard: string;
  tagged: boolean;
  pages: string;
  ppi: number;
  /** size of the last download per format, as a hint */
  lastSize: Partial<Record<ExportFormat, number>>;
}

export const PPI_MIN = 36, PPI_MAX = 600, PPI_DEFAULT = 144;
export const DEFAULT_PREFS: ExportPrefs = { format: "pdf", standard: "", tagged: true, pages: "", ppi: PPI_DEFAULT, lastSize: {} };

const key = (projectId: string) => `typst-collab:export:${projectId}`;

/** Stored prefs merged over the defaults; anything malformed falls back field by field. */
export function readPrefs(projectId: string): ExportPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(key(projectId)) ?? "null") as Partial<ExportPrefs> | null;
    if (!raw || typeof raw !== "object") return DEFAULT_PREFS;
    return {
      format: raw.format === "png" || raw.format === "svg" ? raw.format : "pdf",
      standard: typeof raw.standard === "string" ? raw.standard : "",
      tagged: typeof raw.tagged === "boolean" ? raw.tagged : true,
      pages: typeof raw.pages === "string" ? raw.pages.slice(0, 400) : "",
      ppi: typeof raw.ppi === "number" && raw.ppi >= PPI_MIN && raw.ppi <= PPI_MAX ? Math.round(raw.ppi) : PPI_DEFAULT,
      lastSize: raw.lastSize && typeof raw.lastSize === "object" ? raw.lastSize : {},
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function writePrefs(projectId: string, prefs: ExportPrefs) {
  try { localStorage.setItem(key(projectId), JSON.stringify(prefs)); } catch { /* quota or private mode */ }
}
