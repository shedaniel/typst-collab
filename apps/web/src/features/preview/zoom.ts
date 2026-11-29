/** Zoom math for the preview (pure). Zoom 1 = 100% = 96 CSS px per inch of paper. */

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 5;
export const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number.isFinite(z) ? z : 1));

/**
 * Multiplicative factor for one Ctrl/Cmd+wheel event. Trackpad pinches arrive as many small pixel deltas, mouse wheels
 * as big notches (or lines/pages); one notch is capped so it zooms by about 20%.
 */
export function wheelFactor(deltaY: number, deltaMode = 0): number {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  const d = Math.max(-24, Math.min(24, px));
  return Math.exp(-d * 0.01);
}

/** Next/previous step from the current zoom (for buttons and + / - keys). */
export function stepZoom(current: number, dir: 1 | -1): number {
  const next = dir > 0 ? ZOOM_STEPS.find((z) => z > current + 0.01) : [...ZOOM_STEPS].reverse().find((z) => z < current - 0.01);
  return next ?? clampZoom(current);
}

/** Distance between two touches and their midpoint (for pinch on touch screens). */
export function pinch(a: { clientX: number; clientY: number }, b: { clientX: number; clientY: number }) {
  return { dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
}
