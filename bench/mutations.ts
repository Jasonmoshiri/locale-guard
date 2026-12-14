// Planted mistakes. Most change one message (as ICU, before it is written out in each format);
// some change the written file, for mistakes only a format can have (an Android apostrophe, a
// gettext header, a printf type).

import { integers, supported } from "../src/plurals.ts";
import { type Corpus, type Files, type Format, ICU_FORMATS, PRINTF_FORMATS, GETTEXT_PLURALS, platformLocale } from "./writers.ts";

export type Rng = () => number;

export function rng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const pick = <T>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];

const RTL = ["ar", "he", "fa"];
const ZWNJ = "‌";

export interface MessageMutation {
  cls: string;
  what: string;
  expect: string[];
  formats?: readonly Format[];
  /** Change the target message; undefined when it doesn't apply. */
  apply(text: string, ctx: { locale: string; id: string; en: string; corpus: Corpus; r: Rng }): string | undefined;
}

export interface FileMutation {
  cls: string;
  what: string;
  expect: string[];
  formats: readonly Format[];
  /** Change the written files for this locale; returns the changed files, or undefined. */
  apply(files: Files, ctx: { format: Format; locale: string; r: Rng }): Files | undefined;
}

const simpleArgs = (t: string) => [...t.matchAll(/\{([a-z]+)\}/g)];

function replaceAt(text: string, at: number, len: number, by: string): string {
  return text.slice(0, at) + by + text.slice(at + len);
}

/** Option bodies of the top-level plural, with their positions. */
function pluralBranches(text: string): { key: string; start: number; end: number }[] {
  const m = /\{\s*\w+\s*,\s*plural\s*,/.exec(text);
  if (!m) return [];
  const out: { key: string; start: number; end: number }[] = [];
  let i = m.index + m[0].length;
  for (;;) {
    const k = /^\s*(=?\w+)\s*\{/.exec(text.slice(i));
    if (!k) break;
    const start = i + k[0].length;
    let depth = 1;
    let j = start;
    for (; j < text.length && depth > 0; j++) {
      if (text[j] === "{") depth++;
      else if (text[j] === "}") depth--;
    }
    out.push({ key: k[1], start: i, end: j });
    i = j;
  }
  return out;
}

/** Letters outside {…} and <…>, where wording can change without touching syntax. */
function wordLetters(text: string, test: RegExp): number[] {
  const out: number[] = [];
  let brace = 0;
  let tag = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{") brace++;
    else if (c === "}") brace = Math.max(0, brace - 1);
    else if (c === "<") tag = true;
    else if (c === ">") tag = false;
    else if (!tag && test.test(c) && /\p{L}/u.test(text[i - 1] ?? "") && /\p{L}/u.test(text[i + 1] ?? "")) {
      // Inside a plural, only text in an option body counts (depth 2), not the keywords.
      const inPlural = /plural|select/.test(text);
      if (!inPlural ? brace === 0 : brace === 2) out.push(i);
    }
  }
  return out;
}

const DONOR: Record<string, string> = {
  de: "ru", fr: "ru", es: "ru", "pt-BR": "ru", pl: "ru", ru: "de", ja: "ko", "zh-CN": "ko", ko: "ru", ar: "he", he: "ar", fa: "he",
};
const BRAND: Record<string, string> = {
  de: "Akme", fr: "Akmé", es: "Acmé", "pt-BR": "Ácme", pl: "Akme", ru: "Акме", ja: "アクメ", "zh-CN": "艾克米", ko: "애크미",
  ar: "أكمي", he: "אקמי", fa: "اکمی",
};
const FEMALE: Record<string, string> = {
  de: "weiblich", fr: "femme", es: "mujer", "pt-BR": "feminino", pl: "kobieta", ru: "женский", ja: "女性", "zh-CN": "女",
  ko: "여성", ar: "أنثى", he: "נקבה", fa: "زن",
};
const LOOKALIKE: Record<string, string> = { a: "а", e: "е", o: "о", p: "р", c: "с", x: "х", "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "х": "x" };

const NAMED_FORMATS: Format[] = ["icu-json", "i18next", "rails-yaml", "po", "xliff12", "xliff20"];

export const MESSAGE_MUTATIONS: MessageMutation[] = [
  {
    cls: "placeholder dropped", what: "a placeholder deleted", expect: ["placeholders"],
    apply(t, { r }) {
      const args = simpleArgs(t);
      if (!args.length) return undefined;
      const a = pick(r, args);
      return replaceAt(t, a.index!, a[0].length, "").replace(/ {2,}/g, " ");
    },
  },
  {
    cls: "placeholder renamed", what: "a placeholder's name misspelled ({name} → {nmae})", expect: ["placeholders"], formats: NAMED_FORMATS,
    apply(t, { r }) {
      const args = simpleArgs(t);
      if (!args.length) return undefined;
      const a = pick(r, args);
      const n = a[1];
      const typo = n.length >= 4 ? n[0] + n[2] + n[1] + n.slice(3) : n + "e";
      return replaceAt(t, a.index!, a[0].length, `{${typo}}`);
    },
  },
  {
    cls: "tag dropped", what: "a markup tag pair removed", expect: ["tags"],
    apply(t) {
      const m = /<(b|link)>(.*?)<\/\1>/.exec(t);
      return m ? replaceAt(t, m.index, m[0].length, m[2]) : undefined;
    },
  },
  {
    cls: "plural form missing", what: "a plural form the language needs removed (Russian few, Arabic two...)", expect: ["plurals", "plural-forms"],
    apply(t, { locale, r }) {
      if (!supported(locale)) return undefined;
      const nums = integers(locale);
      const cands = pluralBranches(t).filter((b) => b.key !== "other" && !b.key.startsWith("=") && (nums.get(b.key)?.length ?? 0) > 0);
      if (!cands.length) return undefined;
      const b = pick(r, cands);
      return replaceAt(t, b.start, b.end - b.start, "");
    },
  },
  {
    cls: "plural count dropped", what: "# removed from a form that covers many numbers (Russian one: 1, 21, 31...)", expect: ["plural-count", "placeholders"],
    apply(t, { locale, r }) {
      if (!supported(locale)) return undefined;
      const nums = integers(locale);
      // Numbers a category covers beyond the message's own exact cases (=0 takes 0 out of Persian "one").
      const exact = new Set(pluralBranches(t).filter((b) => b.key.startsWith("=")).map((b) => Number(b.key.slice(1))));
      const covers = (k: string) => (nums.get(k) ?? []).filter((n) => !exact.has(n)).length;
      const cands = pluralBranches(t).filter((b) => !b.key.startsWith("=") && covers(b.key) > 1 && t.slice(b.start, b.end).includes("#"));
      if (!cands.length) return undefined;
      const b = pick(r, cands);
      const body = t.slice(b.start, b.end).replace(/#\s?/, "");
      return replaceAt(t, b.start, b.end - b.start, body);
    },
  },
  {
    cls: "ICU syntax broken", what: "a closing brace deleted", expect: ["icu-syntax"], formats: ICU_FORMATS,
    apply(t) {
      const at = t.lastIndexOf("}");
      return at < 0 ? undefined : replaceAt(t, at, 1, "");
    },
  },
  {
    cls: "select key translated", what: 'the select case "female" translated', expect: ["icu-select"], formats: ICU_FORMATS,
    apply(t, { locale }) {
      return t.includes("female {") ? t.replace("female {", `${FEMALE[locale]} {`) : undefined;
    },
  },
  {
    cls: "left untranslated", what: "the English text left in (messages of three words or more)", expect: ["untranslated"],
    apply(t, { en }) {
      const words = en.replace(/\{[^{}]*\}|<[^>]+>/g, " ").match(/\p{L}{2,}/gu)?.length ?? 0;
      return words >= 3 && !/plural|select/.test(en) ? en : undefined;
    },
  },
  {
    cls: "wrong language", what: "another language's translation pasted in", expect: ["script"],
    apply(_t, { locale, id, corpus }) {
      const donor = corpus[DONOR[locale]]?.[id];
      return donor && !/plural|select/.test(donor) ? donor : undefined;
    },
  },
  {
    cls: "brand changed", what: '"Acme" translated or transliterated', expect: ["glossary"],
    apply(t, { locale }) {
      return t.includes("Acme") ? t.replace("Acme", BRAND[locale]) : undefined;
    },
  },
  {
    cls: "Arabic/Persian letters", what: "Arabic ي ك in Persian, Persian ی ک in Arabic", expect: ["arabic-letters"],
    apply(t, { locale, r }) {
      const swaps: [string, string][] = locale === "fa" ? [["ی", "ي"], ["ک", "ك"]] : locale === "ar" ? [["ي", "ی"], ["ك", "ک"]] : [];
      const usable = swaps.filter(([a]) => wordLetters(t, new RegExp(a)).length || t.replace(/\{[^{}]*\}/g, "").includes(a));
      if (!usable.length) return undefined;
      const [from, to] = pick(r, usable);
      const spots = [...t.matchAll(new RegExp(from, "g"))].map((m) => m.index!).filter((i) => !/[{,]\s*$/.test(t.slice(0, i)));
      return spots.length ? replaceAt(t, pick(r, spots), 1, to) : undefined;
    },
  },
  {
    cls: "reversed brackets", what: "( ) or « » stored reversed in right-to-left text", expect: ["brackets"],
    apply(t, { locale }) {
      if (!RTL.includes(locale)) return undefined;
      for (const [o, c] of [["(", ")"], ["«", "»"]]) {
        const i = t.indexOf(o);
        const j = t.indexOf(c, i);
        if (i >= 0 && j > i) return replaceAt(replaceAt(t, j, 1, o), i, 1, c);
      }
      return undefined;
    },
  },
  {
    cls: "unbalanced bidi control", what: "an embedding or isolate opened and never closed", expect: ["bidi-controls"],
    apply(t, { r }) {
      return pick(r, ["‫", "⁧", "‪", "⁦"]) + t;
    },
  },
  {
    cls: "RTL line starts left-to-right", what: "the RLM removed before a leading placeholder, or a text placeholder moved first", expect: ["rtl-first-strong"],
    apply(t, { locale }) {
      if (!RTL.includes(locale) || /plural|select/.test(t)) return undefined;
      if (t.startsWith("‏")) return t.slice(1);
      const a = simpleArgs(t).find((m) => !["count", "days", "limit"].includes(m[1]));
      if (!a || a.index === 0) return undefined;
      return `${a[0]} ${replaceAt(t, a.index!, a[0].length, "").replace(/ {2,}/g, " ").trim()}`;
    },
  },
  {
    cls: "too long", what: "the text tripled past 2.5× the source (or past the 20-character limit)", expect: ["length"],
    apply(t, { en }) {
      if (/[{<]/.test(t)) return undefined;
      const chars = (x: string) => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(x)].length;
      let out = t;
      while (chars(out) <= Math.max(chars(en) * 2.5, chars(en) + 20)) out += " " + t;
      return out;
    },
  },
  {
    cls: "Persian ZWNJ as space", what: "a zero-width non-joiner typed as a space (می شود, یادداشت ها)", expect: ["persian-zwnj"],
    apply(t, { locale, r }) {
      if (locale !== "fa") return undefined;
      // "هیچ کس" written apart is an accepted spelling, so it is no mistake.
      const spots = [...t.matchAll(new RegExp(ZWNJ, "g"))].map((m) => m.index!).filter((i) => t.slice(i - 3, i) !== "هیچ");
      return spots.length ? replaceAt(t, pick(r, spots), 1, " ") : undefined;
    },
  },
  {
    cls: "Latin punctuation in RTL", what: "؟ or ، typed as ? or ,", expect: ["rtl-punctuation"],
    apply(t, { locale }) {
      if (!["fa", "ar"].includes(locale)) return undefined;
      if (t.includes("؟")) return t.replace("؟", "?");
      if (t.includes("،")) return t.replace("،", ",");
      return undefined;
    },
  },
  {
    cls: "look-alike letter", what: "one Latin letter swapped for its Cyrillic twin (or back)", expect: ["mixed-script"],
    apply(t, { locale, r }) {
      if (!["de", "fr", "es", "pt-BR", "pl", "ru"].includes(locale)) return undefined;
      const spots = wordLetters(t, locale === "ru" ? /[аеорсх]/ : /[aeopcx]/);
      if (!spots.length) return undefined;
      const i = pick(r, spots);
      return replaceAt(t, i, 1, LOOKALIKE[t[i]]);
    },
  },
  {
    cls: "trailing space", what: "a space added at the end", expect: ["whitespace"],
    formats: ["icu-json", "i18next", "rails-yaml", "po", "xliff12", "xliff20", "apple", "xcstrings"],
    apply(t) {
      return t + " ";
    },
  },
];

// ---- file-level mistakes ----

function androidDir(locale: string): string {
  return `values-${({ "pt-BR": "pt-rBR", "zh-CN": "zh-rCN" } as Record<string, string>)[locale] ?? locale}/`;
}

/** The written files that belong to one locale. */
export function filesOf(format: Format, files: Files, locale: string): string[] {
  const loc = platformLocale(format, locale);
  return [...files.keys()].filter((p) => {
    if (format === "xcstrings") return true;
    if (format === "android") return locale === "en" ? p.includes("/values/") : p.includes(`/${androidDir(locale)}`);
    if (format === "apple") return p.includes(`/${loc}.lproj/`);
    return p.includes(`/${loc}.`) || p.includes(`/${loc}/`);
  });
}

function changeOne(files: Files, path: string, find: RegExp, r: Rng, by: (m: RegExpMatchArray) => string): Files | undefined {
  const text = files.get(path)!;
  const ms = [...text.matchAll(new RegExp(find.source, find.flags.includes("g") ? find.flags : find.flags + "g"))];
  if (!ms.length) return undefined;
  const m = pick(r, ms);
  return new Map([[path, replaceAt(text, m.index!, m[0].length, by(m))]]);
}

/** Change placeholders inside one localization of a String Catalog. */
function xcstringsEdit(files: Files, locale: string, r: Rng, edit: (value: string, key: string) => string | undefined): Files | undefined {
  const [path, text] = [...files][0];
  const doc = JSON.parse(text);
  const loc = platformLocale("xcstrings", locale);
  const spots: { set: (v: string) => void; value: string; key: string }[] = [];
  for (const [key, entry] of Object.entries<{ localizations: Record<string, { stringUnit?: { value: string }; variations?: { plural: Record<string, { stringUnit: { value: string } }> } }> }>(doc.strings)) {
    const l = entry.localizations[loc];
    if (!l) continue;
    if (l.stringUnit) spots.push({ value: l.stringUnit.value, key, set: (v) => (l.stringUnit!.value = v) });
    for (const f of Object.values(l.variations?.plural ?? {})) spots.push({ value: f.stringUnit.value, key, set: (v) => (f.stringUnit.value = v) });
  }
  const usable = spots.map((s) => ({ s, v: edit(s.value, s.key) })).filter((x) => x.v !== undefined && x.v !== x.s.value);
  if (!usable.length) return undefined;
  const { s, v } = pick(r, usable);
  s.set(v!);
  return new Map([[path, JSON.stringify(doc, null, 2) + "\n"]]);
}

export const FILE_MUTATIONS: FileMutation[] = [
  {
    cls: "printf type changed", what: "%d ↔ %s/%@ in a translation", expect: ["placeholders"], formats: PRINTF_FORMATS,
    apply(files, { format, locale, r }) {
      if (format === "xcstrings") {
        return xcstringsEdit(files, locale, r, (v) => {
          const m = /%(\d+\$)?[d@]/.exec(v);
          return m ? replaceAt(v, m.index, m[0].length, m[0].endsWith("d") ? m[0].slice(0, -1) + "@" : m[0].slice(0, -1) + "d") : undefined;
        });
      }
      const path = pick(r, filesOf(format, files, locale));
      return changeOne(files, path, /%(\d+\$)?[ds@]/g, r, (m) => (m[0].endsWith("d") ? m[0].slice(0, -1) + (format === "apple" ? "@" : "s") : m[0].slice(0, -1) + "d"));
    },
  },
  {
    cls: "printf numbers lost", what: "%2$s %1$d written as %s %d where the translation reorders them", expect: ["placeholders"], formats: PRINTF_FORMATS,
    apply(files, { format, locale, r }) {
      const reordered = /%2\$[^%]*%1\$/;
      const strip = (s: string) => s.replace(/%(\d+)\$/g, "%");
      if (format === "xcstrings") return xcstringsEdit(files, locale, r, (v) => (reordered.test(v) ? strip(v) : undefined));
      for (const path of filesOf(format, files, locale)) {
        const text = files.get(path)!;
        const lines = text.split("\n");
        const idx = lines.map((l, i) => (reordered.test(l) ? i : -1)).filter((i) => i >= 0);
        if (!idx.length) continue;
        const i = pick(r, idx);
        lines[i] = strip(lines[i]);
        return new Map([[path, lines.join("\n")]]);
      }
      return undefined;
    },
  },
  {
    cls: "Android apostrophe", what: "\\' written as a bare '", expect: ["android-escape"], formats: ["android"],
    apply(files, { locale, r }) {
      const path = filesOf("android", files, locale)[0];
      return path ? changeOne(files, path, /\\'/g, r, () => "'") : undefined;
    },
  },
  {
    cls: "gettext Plural-Forms wrong", what: 'the header set to the English "nplurals=2; plural=(n != 1);"', expect: ["plural-forms"], formats: ["po"],
    apply(files, { locale }) {
      const header = GETTEXT_PLURALS[locale];
      if (!header || header === "nplurals=2; plural=(n != 1);") return undefined;
      const path = filesOf("po", files, locale)[0];
      return new Map([[path, files.get(path)!.replace(header, "nplurals=2; plural=(n != 1);")]]);
    },
  },
  {
    cls: "duplicate key", what: "an entry repeated", expect: ["duplicate-key"], formats: ["icu-json", "i18next", "rails-yaml", "po", "android", "apple"],
    apply(files, { format, locale, r }) {
      const path = filesOf(format, files, locale).find((p) => !p.endsWith(".stringsdict"))!;
      const text = files.get(path)!;
      if (format === "po") {
        const blocks = text.split("\n\n");
        const i = 1 + Math.floor(r() * (blocks.length - 2));
        blocks.splice(i, 0, blocks[i]);
        return new Map([[path, blocks.join("\n\n")]]);
      }
      const lines = text.split("\n");
      const re = format === "android" ? /^\s*<string name=/ : format === "apple" ? /^"/ : format === "rails-yaml" ? /^\s+[\w.]+: "/ : /^\s+"[^"]+": ".*",$/;
      const idx = lines.map((l, i) => (re.test(l) ? i : -1)).filter((i) => i >= 0);
      if (!idx.length) return undefined;
      const i = pick(r, idx);
      lines.splice(i, 0, lines[i]);
      return new Map([[path, lines.join("\n")]]);
    },
  },
  {
    cls: "file syntax broken", what: "a comma, quote, semicolon or closing tag deleted", expect: ["syntax"],
    formats: ["icu-json", "i18next", "rails-yaml", "po", "xliff12", "xliff20", "android", "apple", "xcstrings"],
    apply(files, { format, locale, r }) {
      const paths = filesOf(format, files, locale).filter((p) => !p.endsWith(".stringsdict"));
      const path = pick(r, paths);
      switch (format) {
        case "icu-json": case "i18next": case "xcstrings": return changeOne(files, path, /",\n/g, r, () => '"\n');
        case "rails-yaml": return changeOne(files, path, /: "([^"\n]*)"\n/g, r, (m) => `: "${m[1]}\n`);
        case "po": return changeOne(files, path, /^msgstr(\[\d\])? "(.*)"$/gm, r, (m) => `msgstr${m[1] ?? ""} "${m[2]}`);
        case "xliff12": case "xliff20": return changeOne(files, path, /<\/target>/g, r, () => "");
        case "android": return changeOne(files, path, /<\/string>/g, r, () => "");
        case "apple": return changeOne(files, path, /";\n/g, r, () => '"\n');
      }
      return undefined;
    },
  },
];

