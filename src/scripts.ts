// Writing-system checks: is the text in the language's script, are look-alike letters mixed in a
// word, and the right-to-left problems that break Persian, Arabic and Hebrew interfaces: unbalanced
// bidi controls, a line whose direction a placeholder decides, reversed brackets, Arabic letters
// in Persian (and back), mixed digit sets, Latin punctuation and missing zero-width non-joiners.

import type { Severity } from "./types.ts";

export interface TextIssue {
  rule: string;
  severity: Severity;
  message: string;
}

const RTL = new Set(["ar", "fa", "he", "iw", "ur", "ps", "sd", "ug", "yi", "dv", "ckb", "syr", "ku-arab"]);

const BY_LANGUAGE: Record<string, string[]> = {
  ru: ["Cyrillic"], uk: ["Cyrillic"], bg: ["Cyrillic"], be: ["Cyrillic"], mk: ["Cyrillic"], sr: ["Cyrillic"],
  kk: ["Cyrillic"], ky: ["Cyrillic"], mn: ["Cyrillic"], tg: ["Cyrillic"],
  ar: ["Arabic"], fa: ["Arabic"], ur: ["Arabic"], ps: ["Arabic"], sd: ["Arabic"], ug: ["Arabic"], ckb: ["Arabic"],
  he: ["Hebrew"], iw: ["Hebrew"], yi: ["Hebrew"],
  el: ["Greek"], ja: ["Han", "Hiragana", "Katakana"], zh: ["Han"], ko: ["Hangul", "Han"],
  th: ["Thai"], lo: ["Lao"], km: ["Khmer"], my: ["Myanmar"], si: ["Sinhala"],
  hi: ["Devanagari"], mr: ["Devanagari"], ne: ["Devanagari"], bn: ["Bengali"], as: ["Bengali"],
  ta: ["Tamil"], te: ["Telugu"], kn: ["Kannada"], ml: ["Malayalam"], gu: ["Gujarati"], pa: ["Gurmukhi"],
  ka: ["Georgian"], hy: ["Armenian"], am: ["Ethiopic"], ti: ["Ethiopic"], dv: ["Thaana"],
};

const SCRIPT_TESTS: [string, RegExp][] = [
  "Latin", "Cyrillic", "Greek", "Arabic", "Hebrew", "Han", "Hiragana", "Katakana", "Hangul", "Thai", "Lao",
  "Khmer", "Myanmar", "Sinhala", "Devanagari", "Bengali", "Tamil", "Telugu", "Kannada", "Malayalam",
  "Gujarati", "Gurmukhi", "Georgian", "Armenian", "Ethiopic", "Thaana",
].map((s) => [s, new RegExp(`\\p{Script=${s}}`, "u")]);

const SUBTAG_SCRIPT: Record<string, string> = {
  latn: "Latin", cyrl: "Cyrillic", arab: "Arabic", hebr: "Hebrew", hans: "Han", hant: "Han", grek: "Greek",
};

export function language(locale: string): string {
  return locale.toLowerCase().split(/[-_]/)[0];
}

export function isRtl(locale: string): boolean {
  const l = locale.toLowerCase().replace("_", "-");
  if (/-arab\b|-hebr\b/.test(l)) return true;
  if (/-latn\b|-cyrl\b/.test(l)) return false;
  return RTL.has(language(l)) || RTL.has(l);
}

export function expectedScripts(locale: string): string[] {
  const parts = locale.toLowerCase().split(/[-_]/);
  const sub = parts.find((p) => p.length === 4 && SUBTAG_SCRIPT[p]);
  if (sub) return language(locale) === "ja" ? BY_LANGUAGE.ja : [SUBTAG_SCRIPT[sub]];
  return BY_LANGUAGE[parts[0]] ?? ["Latin"];
}

export function scriptOf(ch: string): string | undefined {
  for (const [name, re] of SCRIPT_TESTS) if (re.test(ch)) return name;
  return undefined;
}

export function scriptCounts(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const ch of text) {
    if (!/\p{L}/u.test(ch)) continue;
    const s = scriptOf(ch) ?? "Other";
    out.set(s, (out.get(s) ?? 0) + 1);
  }
  return out;
}

/** Remove what is never translated before looking at letters: URLs, emails, code-ish tokens. */
export function visibleWords(text: string, keep: string[] = []): string {
  let t = text
    .replace(/\bhttps?:\/\/\S+|\bwww\.\S+/g, " ")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, " ")
    .replace(/`[^`]*`/g, " ");
  for (const k of keep) if (k) t = t.split(k).join(" ");
  return t;
}

const HOMOGLYPH_SCRIPTS = new Set(["Latin", "Cyrillic", "Greek"]);

/** Is the text in the expected script, and does any word mix Latin, Cyrillic and Greek letters? */
export function scriptIssues(visible: string, locale: string): TextIssue[] {
  const out: TextIssue[] = [];
  const expected = expectedScripts(locale);
  const counts = scriptCounts(visible);
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const inExpected = expected.reduce((a, s) => a + (counts.get(s) ?? 0), 0);
  const [main] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  // Latin words (brands, shortcuts, file types) turn up in any language, so only a non-Latin
  // script can outweigh the expected one: "Перейти на Pro" in a French file is still Russian.
  if (main && !expected.includes(main[0]) && main[0] !== "Latin" && inExpected > 0 && main[1] >= 4 && main[1] >= 2 * inExpected) {
    out.push({ rule: "script", severity: "error", message: `the text is mostly ${main[0]} letters (${main[1]} against ${inExpected} ${expected.join("/")}): a translation for another language in this file?` });
  }
  // A single letter is enough when it is from another non-Latin script (홈 in a Japanese file).
  if ((total >= 2 || (main && main[0] !== "Latin" && main[0] !== "Other")) && inExpected === 0) {
    const words = visible.match(/[\p{L}\p{M}]{2,}/gu)?.length ?? 0;
    const keptTerm = main[0] === "Latin" && words < 2;
    out.push({
      rule: "script",
      severity: keptTerm ? "warning" : "error",
      message: keptTerm
        ? `"${visible.trim()}" has no ${expected.join("/")} letters; fine if it is a name or a term kept in English`
        : `the text is in ${main[0]} letters, with no ${expected.join("/")} letters: a translation for another language in this file?`,
    });
  }
  for (const word of visible.match(/[\p{L}\p{M}]+/gu) ?? []) {
    const scripts = new Set<string>();
    for (const ch of word) {
      const s = scriptOf(ch);
      if (s && HOMOGLYPH_SCRIPTS.has(s)) scripts.add(s);
    }
    if (scripts.size > 1) {
      const odd = [...word].filter((ch) => scriptOf(ch) !== (expected.includes("Latin") ? "Latin" : expected[0]))
        .map((ch) => `${ch} U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`);
      out.push({
        rule: "mixed-script",
        severity: "error",
        message: `"${word}" mixes ${[...scripts].join(" and ")} letters (${odd.slice(0, 3).join(", ")}); they look alike but break search, spell-check and sorting`,
      });
    }
  }
  return out;
}

// ---- bidi controls --------------------------------------------------------------------------

const NAMES: Record<string, string> = {
  "‪": "LRE", "‫": "RLE", "‬": "PDF", "‭": "LRO", "‮": "RLO",
  "⁦": "LRI", "⁧": "RLI", "⁨": "FSI", "⁩": "PDI",
};

/** Embeddings and isolates must close, or their direction spills into whatever follows. */
export function bidiIssues(text: string): TextIssue[] {
  const out: TextIssue[] = [];
  const stack: string[] = [];
  let strayClose = "";
  for (const ch of text) {
    const name = NAMES[ch];
    if (!name) continue;
    if (name === "PDF") {
      const top = stack.at(-1);
      if (top && top !== "isolate") stack.pop();
      else strayClose ||= "PDF";
    } else if (name === "PDI") {
      const at = stack.lastIndexOf("isolate");
      if (at >= 0) stack.length = at;
      else strayClose ||= "PDI";
    } else stack.push(name.endsWith("I") ? "isolate" : name);
  }
  if (stack.length || strayClose) {
    const opened = [...text].filter((c) => NAMES[c] && !["PDF", "PDI"].includes(NAMES[c])).map((c) => NAMES[c]);
    const closed = [...text].filter((c) => NAMES[c] === "PDF" || NAMES[c] === "PDI").map((c) => NAMES[c]);
    out.push({
      rule: "bidi-controls",
      severity: "error",
      message: `unbalanced bidi controls (opened: ${opened.join(" ") || "none"}; closed: ${closed.join(" ") || "none"}); the direction leaks into the text that follows`,
    });
  }
  if (/[‭‮]/.test(text)) {
    out.push({
      rule: "bidi-controls",
      severity: "warning",
      message: `${/‮/.test(text) ? "RLO (U+202E)" : "LRO (U+202D)"} forces the letter order and hides what is stored; use isolates (U+2066–U+2069) or marks (U+200E, U+200F)`,
    });
  }
  return out;
}

// ---- right-to-left text -----------------------------------------------------------------------

const STRONG_RTL = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
const EXPLICIT_RTL = /^[\s\p{P}]*[‏؜‫‮⁧]/u;

export interface Leading {
  /** The placeholder the line starts with, if it comes before any right-to-left letter. */
  raw: string;
  numeric: boolean;
}

/** Find what decides the direction where the first strong letter does (dir="auto", Android's default). */
export function firstStrong(text: string, placeholders: { raw: string; at: number; numeric: boolean }[]): Leading | "ltr" | "rtl" | undefined {
  if (EXPLICIT_RTL.test(text)) return "rtl";
  const sorted = [...placeholders].sort((a, b) => a.at - b.at);
  let i = 0;
  while (i < text.length) {
    const ph = sorted.find((p) => p.at === i);
    if (ph) {
      if (!ph.numeric) return { raw: ph.raw, numeric: false };
      i += ph.raw.length;
      continue;
    }
    const ch = String.fromCodePoint(text.codePointAt(i)!);
    if (ch === "<") {
      const close = text.indexOf(">", i);
      if (close > i) { i = close + 1; continue; }
    }
    if (STRONG_RTL.test(ch) && /\p{L}/u.test(ch)) return "rtl";
    if (/\p{L}/u.test(ch)) return "ltr";
    if (ch === "‎" || ch === "‪" || ch === "‭" || ch === "⁦") return "ltr";
    i += ch.length;
  }
  return undefined;
}

const PAIRS: [string, string][] = [["(", ")"], ["[", "]"], ["«", "»"]];

const FA_WRONG: [RegExp, string][] = [
  [/ي/u, "ي (Arabic yeh, U+064A): Persian uses ی (U+06CC)"],
  [/ى/u, "ى (alef maksura, U+0649): Persian uses ی (U+06CC)"],
  [/ك/u, "ك (Arabic kaf, U+0643): Persian uses ک (U+06A9)"],
  [/[٠-٩]/u, "Arabic-Indic digits (٠–٩): Persian uses ۰–۹ (U+06F0–U+06F9); ٤ ٥ ٦ have different shapes"],
];
const AR_WRONG: [RegExp, string][] = [
  [/ی/u, "ی (Farsi yeh, U+06CC): Arabic uses ي (U+064A) or ى (U+0649); the dots decide the word"],
  [/ک/u, "ک (keheh, U+06A9): Arabic uses ك (U+0643)"],
  [/[۰-۹]/u, "Persian digits (۰–۹): Arabic uses ٠–٩ (U+0660–U+0669) or 0–9"],
];

/**
 * Right-to-left checks. `raw` is the message as stored; `visible` has placeholders and tags taken
 * out; `leading` is what firstStrong found.
 */
export function rtlIssues(raw: string, visible: string, locale: string, leading: ReturnType<typeof firstStrong>,
  sourceVisible?: string): TextIssue[] {
  const out: TextIssue[] = [];
  const lang = language(locale);
  const hasRtlLetters = STRONG_RTL.test(visible);
  if (!hasRtlLetters) return out;

  if (leading === "ltr") {
    const word = /[\p{L}][\p{L}\p{M}\p{N}.-]*/u.exec(visible)?.[0] ?? "";
    out.push({
      rule: "rtl-first-strong",
      severity: "warning",
      message: `starts with the left-to-right "${word}"; where direction comes from the first strong letter (dir="auto", Android's default) the whole line runs left to right. Start it with U+200F (RIGHT-TO-LEFT MARK) or reword`,
    });
  } else if (leading && typeof leading === "object") {
    out.push({
      rule: "rtl-first-strong",
      severity: "warning",
      message: `starts with ${leading.raw}; where direction comes from the first strong letter (dir="auto", Android's default) a Latin value turns the whole line left to right. Start it with U+200F (RIGHT-TO-LEFT MARK) or reword`,
    });
  }

  for (const [open, close] of PAIRS) {
    const firstClose = visible.indexOf(close);
    const firstOpen = visible.indexOf(open);
    if (firstClose < 0 || firstOpen < 0 || firstClose > firstOpen) continue;
    if (sourceVisible && sourceVisible.indexOf(close) >= 0 && sourceVisible.indexOf(close) < sourceVisible.indexOf(open)) continue;
    out.push({
      rule: "brackets",
      severity: "error",
      message: `reversed brackets "${close}…${open}": right-to-left display mirrors brackets itself, so store "${open}" first; as written they show inside out`,
    });
  }

  if (lang === "fa") {
    for (const [re, what] of FA_WRONG) if (re.test(visible)) out.push({ rule: "arabic-letters", severity: "error", message: `${what}; search and sorting treat them as different letters` });
  } else if (lang === "ar") {
    for (const [re, what] of AR_WRONG) if (re.test(visible)) out.push({ rule: "arabic-letters", severity: "error", message: what });
  }

  if (/[0-9]/.test(visible) && /[٠-٩۰-۹]/.test(visible)) {
    out.push({ rule: "digits", severity: "warning", message: "mixes 0–9 with native digits in one message; pick one set" });
  }

  if (["fa", "ar", "ur", "ps", "ckb", "sd", "ug"].includes(lang)) {
    const m = /([ؠ-يٮ-ۓۺ-ۿ])\s?([?;,])(?!\d)/u.exec(visible);
    if (m) {
      const want = m[2] === "?" ? "؟ (U+061F)" : m[2] === ";" ? "؛ (U+061B)" : "، (U+060C)";
      out.push({ rule: "rtl-punctuation", severity: "warning", message: `Latin "${m[2]}" after Arabic-script text; use ${want}` });
    }
  }

  if (lang === "fa") {
    const prefix = /(?:^|[\s«(\u200F])(ن?می) (?=[\u0620-\u06FF])/u.exec(visible);
    // Bound suffixes, and endings after a final ه (خانه\u200Cای, رفته\u200Cاند), are written with a ZWNJ.
    const suffix = /[\u0620-\u06FF] (ها|های|هایی|هایم|هایت|هایش|تر|ترین|سازی|گذاری|پذیر|پذیری)(?=$|[\s\p{P}])/u.exec(visible)
      ?? /\u0647 (ی|ای|ام|ات|اش|ایم|اید|اند)(?=$|[\s\p{P}])/u.exec(visible);
    if (prefix) {
      const next = /^[\u0620-\u06FF\u200C]+/u.exec(visible.slice(prefix.index + prefix[0].length))?.[0] ?? "";
      out.push({ rule: "persian-zwnj", severity: "warning", message: `"${prefix[1]} ${next}" is written with a space; join it with a zero-width non-joiner (U+200C): ${prefix[1]}\u200C${next}` });
    }
    if (suffix) {
      const word = /[\u0620-\u06FF\u200C]+$/u.exec(visible.slice(0, suffix.index + 1))?.[0] ?? "";
      out.push({ rule: "persian-zwnj", severity: "warning", message: `"${word} ${suffix[1]}" is written with a space; join it with a zero-width non-joiner (U+200C): ${word}\u200C${suffix[1]}` });
    }
    if (/[ؠ-ۿ]​[ؠ-ۿ]/u.test(visible)) {
      out.push({ rule: "persian-zwnj", severity: "warning", message: "a zero-width space (U+200B) between Persian letters; the non-joiner is U+200C" });
    }
  }
  return out;
}
