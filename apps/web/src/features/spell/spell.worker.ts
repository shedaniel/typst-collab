/// <reference lib="webworker" />
import nspell from "nspell";
import { spellLangByCode } from "./languages";

declare const self: DedicatedWorkerGlobalScope;

type Speller = ReturnType<typeof nspell>;
const spellers = new Map<string, Promise<Speller>>();

export type SpellRequest =
  | { t: "check"; id: number; lang: string; words: string[] }
  | { t: "suggest"; id: number; lang: string; word: string };
export type SpellResponse = { id: number; bad?: string[]; suggestions?: string[]; error?: string };

function load(code: string): Promise<Speller> {
  let p = spellers.get(code);
  if (!p) {
    const lang = spellLangByCode(code);
    if (!lang) return Promise.reject(new Error(`No dictionary for ${code}`));
    p = Promise.all([fetch(lang.aff), fetch(lang.dic)]).then(async ([a, d]) => {
      if (!a.ok || !d.ok) throw new Error("Dictionary download failed");
      return nspell(new TextDecoder().decode(await a.arrayBuffer()), new TextDecoder().decode(await d.arrayBuffer()));
    });
    p.catch(() => spellers.delete(code));
    spellers.set(code, p);
  }
  return p;
}

const ok = (s: Speller, w: string) => {
  if (s.correct(w)) return true;
  // sentence-initial capitals and ALL-CAPS shout are fine when the lowercase form is
  const lower = w.toLowerCase();
  if (lower !== w && s.correct(lower)) return true;
  // hyphenated compounds: every part must be a word
  if (w.includes("-")) return w.split("-").filter(Boolean).every((part) => part.length < 2 || s.correct(part) || s.correct(part.toLowerCase()));
  return false;
};

self.onmessage = async (e: MessageEvent<SpellRequest>) => {
  const m = e.data;
  try {
    const s = await load(m.lang);
    if (m.t === "check") self.postMessage({ id: m.id, bad: m.words.filter((w) => !ok(s, w)) } satisfies SpellResponse);
    else self.postMessage({ id: m.id, suggestions: s.suggest(m.word).slice(0, 8) } satisfies SpellResponse);
  } catch (err) {
    self.postMessage({ id: m.id, error: err instanceof Error ? err.message : String(err) } satisfies SpellResponse);
  }
};
