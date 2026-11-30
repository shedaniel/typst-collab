import { blocksOf, codeBlocksOf, renderBlock, type RenderContext } from "./render";
import { highlightBlock } from "./highlight";
import { slugOf } from "./links";

/**
 * The rendered note: one group of DOM nodes per top-level Markdown block. An edit re-lexes the text (cheap) but only renders
 * the blocks whose source changed; every other block keeps its nodes (images do not reload, code stays highlighted, text
 * selections inside them survive). Each element carries `data-line`, the 1-based source line of its block.
 */
export class BlockList {
  private pool = new Map<string, Node[][]>();

  constructor(private host: HTMLElement) {}

  /** `contextKey` identifies everything besides the text that a block's rendering depends on (the note's path, the project's files). */
  update(text: string, ctx: RenderContext, contextKey: string): number {
    const blocks = blocksOf(text);
    const next = new Map<string, Node[][]>();
    const order: Node[] = [];
    for (const b of blocks) {
      const key = `${contextKey}\0${b.raw}`;
      let nodes = this.pool.get(key)?.shift();
      if (!nodes) {
        nodes = renderBlock(b, ctx);
        for (const { lang, code } of codeBlocksOf(nodes)) highlightBlock(code, lang);
      }
      const list = next.get(key);
      if (list) list.push(nodes); else next.set(key, [nodes]);
      for (const n of nodes) if (n.nodeType === 1 && (n as HTMLElement).dataset.line !== String(b.line)) (n as HTMLElement).dataset.line = String(b.line);
      order.push(...nodes);
    }
    this.pool = next;
    const host = this.host;
    let i = 0;
    for (const n of order) {
      if (host.childNodes[i] !== n) host.insertBefore(n, host.childNodes[i] ?? null);
      i++;
    }
    while (host.childNodes.length > order.length) host.lastChild!.remove();
    this.assignSlugs();
    return blocks.length;
  }

  /** Heading anchors: `[x](#some-heading)` finds its target by slug (set as data, never as an `id`). */
  private assignSlugs() {
    const seen = new Map<string, number>();
    for (const h of this.host.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")) h.dataset.slug = slugOf(h.textContent ?? "", seen);
  }

  clear() { this.pool.clear(); this.host.replaceChildren(); }
}

/** The element of the last block that starts at or before `line`. */
export function blockAtLine(host: HTMLElement, line: number): HTMLElement | null {
  let hit: HTMLElement | null = null;
  for (const el of host.children) {
    const l = Number((el as HTMLElement).dataset.line);
    if (!Number.isFinite(l)) continue;
    if (l <= line) hit = el as HTMLElement; else break;
  }
  return hit;
}
