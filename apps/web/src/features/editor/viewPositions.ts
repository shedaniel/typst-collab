import * as Y from "yjs";
import { LruStore, sessionStorageOrNull } from "~/lib/lruStore";

/**
 * Where each file was when its tab was left: the top visible line (as a Yjs relative position, so remote edits move it
 * with the text) plus the pixel offset into that line, and the selection. Restored when the tab is shown again.
 */
export interface EditorPos {
  /** Document offset of the top visible line's start when saved (fallback when the relative position cannot be resolved). */
  topIndex: number;
  top: Y.RelativePosition | null;
  /** Pixels the viewport top sits below the start of that line (negative inside the top padding). */
  dy: number;
  anchor: number;
  head: number;
  relAnchor: Y.RelativePosition | null;
  relHead: Y.RelativePosition | null;
}

export const editorPositions = new LruStore<EditorPos>({ max: 80, storage: sessionStorageOrNull(), storageKey: "typst-collab:editor-pos:v1" });

const rel = (ytext: Y.Text, index: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, index, index === 0 ? 1 : -1)) as unknown as Y.RelativePosition;

export function makeEditorPos(ytext: Y.Text, p: { topIndex: number; dy: number; anchor: number; head: number }): EditorPos {
  return { ...p, top: rel(ytext, p.topIndex), relAnchor: rel(ytext, p.anchor), relHead: rel(ytext, p.head) };
}

/** Map a saved position through everything that changed since (remote edits), clamped to the current text. */
export function resolveEditorPos(pos: EditorPos, ytext: Y.Text): { topIndex: number; dy: number; anchor: number; head: number } {
  const doc = ytext.doc;
  const len = ytext.length;
  const at = (r: Y.RelativePosition | null, fallback: number) => {
    if (r && doc) {
      try {
        const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(r), doc);
        if (abs && abs.type === ytext) return Math.max(0, Math.min(len, abs.index));
      } catch { /* malformed: use the number */ }
    }
    return Math.max(0, Math.min(len, fallback));
  };
  return { topIndex: at(pos.top, pos.topIndex), dy: pos.dy, anchor: at(pos.relAnchor, pos.anchor), head: at(pos.relHead, pos.head) };
}
