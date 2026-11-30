import { useEffect, type RefObject } from "react";

/** Give every cell of every `.adm__table` under `root` a `data-label` from its column header, so the phone layout can show "label: value". */
export function labelCells(root: ParentNode): void {
  for (const table of root.querySelectorAll<HTMLTableElement>("table.adm__table")) {
    const heads = [...table.querySelectorAll<HTMLElement>("thead th")].map((th) => (th.querySelector(".sr-only") ? "" : th.textContent?.trim() ?? ""));
    for (const row of table.querySelectorAll<HTMLTableRowElement>("tbody tr")) {
      [...row.children].forEach((td, i) => { const l = heads[i]; if (l && td instanceof HTMLElement && td.dataset.label !== l) td.dataset.label = l; else if (!l && td instanceof HTMLElement) td.classList.add("is-act"); });
    }
  }
}

/** Keep the labels current as tables load and change. */
export function useStackedTables(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    labelCells(el);
    const mo = new MutationObserver(() => labelCells(el));
    mo.observe(el, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [ref]);
}
