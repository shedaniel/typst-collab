/**
 * Viewport plumbing for phones: `--vvh` / `--vvt` follow the visual viewport (what is left above the on-screen keyboard), `--kb` is the
 * keyboard's height, `html[data-kb]` says whether it is up, and `html.is-touch` marks coarse pointers. Everything here is feature-detected:
 * without `visualViewport` the CSS falls back to `100dvh`.
 */
/** A touch-first device (phone, tablet): coarse primary pointer. */
export const isTouchDevice = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

export function initViewport(): void {
  const root = document.documentElement;
  const vv = window.visualViewport;
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  root.classList.toggle("is-touch", touch);
  if (!vv) return;
  let frame = 0;
  const update = () => {
    frame = 0;
    const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    root.style.setProperty("--vvh", `${Math.round(vv.height)}px`);
    root.style.setProperty("--vvt", `${Math.round(vv.offsetTop)}px`);
    root.style.setProperty("--kb", `${Math.round(kb)}px`);
    const open = touch && (kb > 120 || (vv.height < window.innerHeight * 0.75 && root.classList.contains("kb-field")));
    if ((root.dataset.kb === "open") !== open) root.dataset.kb = open ? "open" : "closed";
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
  vv.addEventListener("resize", schedule);
  vv.addEventListener("scroll", schedule);
  // a field gained focus: the keyboard is about to come up (iOS reports the resize late)
  document.addEventListener("focusin", (e) => { const t = e.target as HTMLElement | null; root.classList.toggle("kb-field", !!t && (t.matches("input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea, [contenteditable=true], .cm-content"))); schedule(); });
  document.addEventListener("focusout", () => { root.classList.remove("kb-field"); schedule(); });
  update();
}
