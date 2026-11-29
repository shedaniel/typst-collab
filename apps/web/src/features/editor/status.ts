import { create } from "zustand";

export interface FormatState {
  bold: boolean; italic: boolean; underline: boolean; strike: boolean; raw: boolean; link: boolean; bullet: boolean; numbered: boolean; quote: boolean;
  /** heading level at the caret, 0 for body text */
  heading: number;
  mode: "markup" | "math" | "code";
  /** The Typst construct under the caret that has an edit dialog. */
  construct: "link" | "image" | "figure" | "table" | "equation" | "footnote" | "cite" | "label" | null;
}

export const NO_FORMAT: FormatState = { bold: false, italic: false, underline: false, strike: false, raw: false, link: false, bullet: false, numbered: false, quote: false, heading: 0, mode: "markup", construct: null };

interface EditorStatus {
  line: number;
  column: number;
  selected: number;
  selectedWords: number;
  /** First line visible in the editor viewport (drives sticky headings). */
  topLine: number;
  /** Height of the pinned-headings bar (0 when hidden); the editor reserves it as a scroll margin. */
  stickyHeight: number;
  /** The editor is scrolled away from the very top. */
  scrolled: boolean;
  format: FormatState;
  vimMode: string | null;
  set(p: Partial<Omit<EditorStatus, "set">>): void;
}

export const useEditorStatus = create<EditorStatus>((set) => ({
  line: 1, column: 1, selected: 0, selectedWords: 0, topLine: 1, stickyHeight: 0, scrolled: false, format: NO_FORMAT, vimMode: null,
  set: (p) => set(p),
}));
