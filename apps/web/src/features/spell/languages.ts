import enAff from "@dict/en/index.aff?url";
import enDic from "@dict/en/index.dic?url";
import gbAff from "@dict/en-gb/index.aff?url";
import gbDic from "@dict/en-gb/index.dic?url";
import deAff from "@dict/de/index.aff?url";
import deDic from "@dict/de/index.dic?url";
import frAff from "@dict/fr/index.aff?url";
import frDic from "@dict/fr/index.dic?url";
import esAff from "@dict/es/index.aff?url";
import esDic from "@dict/es/index.dic?url";
import itAff from "@dict/it/index.aff?url";
import itDic from "@dict/it/index.dic?url";
import ptAff from "@dict/pt/index.aff?url";
import ptDic from "@dict/pt/index.dic?url";
import nlAff from "@dict/nl/index.aff?url";
import nlDic from "@dict/nl/index.dic?url";

/** Hunspell dictionaries, self-hosted as static assets and fetched only when a document uses that language. */
export interface SpellLang { code: string; label: string; aff: string; dic: string }

export const SPELL_LANGS: SpellLang[] = [
  { code: "en", label: "English (US)", aff: enAff, dic: enDic },
  { code: "en-gb", label: "English (UK)", aff: gbAff, dic: gbDic },
  { code: "de", label: "Deutsch", aff: deAff, dic: deDic },
  { code: "fr", label: "Français", aff: frAff, dic: frDic },
  { code: "es", label: "Español", aff: esAff, dic: esDic },
  { code: "it", label: "Italiano", aff: itAff, dic: itDic },
  { code: "pt", label: "Português", aff: ptAff, dic: ptDic },
  { code: "nl", label: "Nederlands", aff: nlAff, dic: nlDic },
];

export const spellLangByCode = (code: string) => SPELL_LANGS.find((l) => l.code === code);

/** Typst `lang: "xx"` (+ optional `region: "yy"`) to one of our dictionaries; null when we have none (e.g. CJK, Arabic). */
export function dictionaryFor(lang: string, region?: string): string | null {
  const l = lang.toLowerCase().split("-")[0]!;
  const r = (region ?? lang.split("-")[1] ?? "").toLowerCase();
  if (l === "en") return r === "gb" || r === "uk" || r === "au" || r === "nz" || r === "za" || r === "ie" ? "en-gb" : "en";
  return SPELL_LANGS.some((x) => x.code === l) ? l : null;
}

export function browserDictionary(): string {
  const nav = typeof navigator !== "undefined" ? navigator.language : "en";
  return dictionaryFor(nav.split("-")[0]!, nav.split("-")[1]) ?? "en";
}
