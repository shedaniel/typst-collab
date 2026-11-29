import type { PdfStandard } from "@typst-collab/shared";

export type StandardGroup = "pdf" | "archival" | "accessible";
export interface StandardInfo { label: string; desc: string; group: StandardGroup }

const INFO: Record<PdfStandard, StandardInfo> = {
  "1.4": { label: "PDF 1.4", desc: "Oldest version Typst writes; for very old readers and print workflows.", group: "pdf" },
  "1.5": { label: "PDF 1.5", desc: "Compatible with practically every reader in use today.", group: "pdf" },
  "1.6": { label: "PDF 1.6", desc: "Compatible with practically every reader in use today.", group: "pdf" },
  "1.7": { label: "PDF 1.7", desc: "Typst’s default; universally supported.", group: "pdf" },
  "2.0": { label: "PDF 2.0", desc: "The current ISO version; some older tools can’t read it yet.", group: "pdf" },
  "a-1b": { label: "PDF/A-1b", desc: "Archival (ISO 19005-1): looks the same forever. No transparency.", group: "archival" },
  "a-1a": { label: "PDF/A-1a", desc: "Archival with full logical structure; requires a tagged PDF.", group: "archival" },
  "a-2b": { label: "PDF/A-2b", desc: "Archival, the usual choice for long-term storage and submissions.", group: "archival" },
  "a-2u": { label: "PDF/A-2u", desc: "Like PDF/A-2b, and all text is guaranteed searchable and copyable.", group: "archival" },
  "a-2a": { label: "PDF/A-2a", desc: "Archival and accessible; requires a tagged PDF.", group: "archival" },
  "a-3b": { label: "PDF/A-3b", desc: "Like PDF/A-2b, but may carry embedded attachments.", group: "archival" },
  "a-3u": { label: "PDF/A-3u", desc: "Like PDF/A-3b, with searchable, copyable text.", group: "archival" },
  "a-3a": { label: "PDF/A-3a", desc: "Archival with attachments and accessibility; requires a tagged PDF.", group: "archival" },
  "a-4": { label: "PDF/A-4", desc: "Archival based on PDF 2.0.", group: "archival" },
  "a-4e": { label: "PDF/A-4e", desc: "PDF/A-4 for engineering documents (3D and rich media).", group: "archival" },
  "a-4f": { label: "PDF/A-4f", desc: "PDF/A-4 with embedded files.", group: "archival" },
  "ua-1": { label: "PDF/UA-1", desc: "Universal accessibility: tagged and screen-reader friendly. Needs alt text for images.", group: "accessible" },
};

export const GROUP_LABEL: Record<StandardGroup, string> = { pdf: "Standard PDF", archival: "Archival (PDF/A)", accessible: "Accessible (PDF/UA)" };

/** Label + one-liner for a standard; unknown values (newer typst) get a generic description. */
export function standardInfo(s: string): StandardInfo {
  return (INFO as Record<string, StandardInfo>)[s] ?? { label: s.toUpperCase().startsWith("A-") ? `PDF/${s.toUpperCase()}` : `PDF ${s}`, desc: "A PDF standard supported by this server’s Typst.", group: /^a-/.test(s) ? "archival" : /^ua-/.test(s) ? "accessible" : "pdf" };
}

/** Standards Typst refuses to write without tags (and therefore without a page selection). */
export const requiresTags = (s: string | null) => !!s && (/^ua-/.test(s) || /^a-[123]a$/.test(s));

export interface TagState {
  /** value the toggle shows */
  checked: boolean;
  disabled: boolean;
  /** why the toggle is locked, shown under it */
  note: string | null;
  /** a combination that cannot be exported */
  conflict: string | null;
  /** `tagged` query param to send (undefined = Typst's default) */
  param: boolean | undefined;
}

/**
 * How the tagged toggle behaves for a choice. Typst tags by default, cannot tag a page selection (it writes an untagged
 * PDF instead), and some standards are only valid when tagged.
 */
export function tagState(o: { standard: string | null; hasRange: boolean; wantTagged: boolean; supportsTags: boolean }): TagState {
  const label = o.standard ? standardInfo(o.standard).label : "";
  if (requiresTags(o.standard)) {
    return {
      checked: true, disabled: true, param: undefined,
      note: `${label} requires a tagged PDF.`,
      conflict: o.hasRange ? `${label} needs a tagged PDF, but Typst can’t tag a page selection. Export all pages or pick another standard.` : null,
    };
  }
  if (!o.supportsTags) return { checked: false, disabled: true, param: undefined, note: "This server’s Typst doesn’t write tagged PDFs.", conflict: null };
  if (o.hasRange) return { checked: false, disabled: true, param: undefined, note: "Typst can’t tag a page selection, so this PDF will be untagged.", conflict: null };
  return { checked: o.wantTagged, disabled: false, param: o.wantTagged ? undefined : false, note: null, conflict: null };
}
