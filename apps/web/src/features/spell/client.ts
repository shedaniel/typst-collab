import type { SpellRequest, SpellResponse } from "./spell.worker";

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve(r: SpellResponse): void }>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./spell.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<SpellResponse>) => { pending.get(e.data.id)?.resolve(e.data); pending.delete(e.data.id); };
  }
  return worker;
}

const call = (req: DistributiveOmit<SpellRequest, "id">) => new Promise<SpellResponse>((resolve) => {
  const id = nextId++;
  pending.set(id, { resolve });
  getWorker().postMessage({ ...req, id });
});
type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;

/** Words that are not in the dictionary. `null` when the dictionary could not be loaded (offline, unknown language). */
export async function checkWords(lang: string, words: string[]): Promise<string[] | null> {
  const r = await call({ t: "check", lang, words });
  return r.error ? null : r.bad ?? [];
}

export async function suggestFor(lang: string, word: string): Promise<string[]> {
  const r = await call({ t: "suggest", lang, word });
  return r.suggestions ?? [];
}
