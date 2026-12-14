// The checks: pair each translation with its source and compare placeholders, tags, ICU structure
// and plural forms, then look at the text itself (script, right-to-left rules, glossary, length).

import { type IcuNode, parseIcu, IcuError, looksLikeIcu, summarize } from "./icu.ts";
import { type Token, type Syntax, tokens, stripTokens, isCount } from "./placeholders.ts";
import { checkForms, singleNumber, otherNumbers, examples, parsePluralForms, comparePluralForms, gettextIntegers, languageName, supported, type PluralFn } from "./plurals.ts";
import { scriptIssues, bidiIssues, rtlIssues, firstStrong, isRtl, language, visibleWords, expectedScripts, scriptCounts } from "./scripts.ts";
import { type Catalog, type Finding, type Severity, type Unit, finding } from "./types.ts";

export type RuleLevel = Severity | "off";

export const RULES: Record<string, { on: boolean; what: string }> = {
  syntax: { on: true, what: "The file can't be read: JSON, YAML, XML, PO or .strings syntax." },
  "duplicate-key": { on: true, what: "The same key twice in one file; one of them silently wins." },
  "android-escape": { on: true, what: "Android escaping: a bare apostrophe, a leading @ or ?, an unknown escape." },
  locale: { on: true, what: "The locale of a file can't be told from its path or content." },
  missing: { on: true, what: "Keys the source has and a translation lacks (users see the source text)." },
  extra: { on: true, what: "Keys a translation has that the source no longer does." },
  empty: { on: true, what: "An empty translation, which shows nothing." },
  untranslated: { on: true, what: "The source text left in a translation, or marked untranslated." },
  fuzzy: { on: true, what: "A gettext entry marked fuzzy, which msgfmt leaves out." },
  placeholders: { on: true, what: "Placeholders dropped, added, renamed, retyped or reordered." },
  tags: { on: true, what: "Markup tags dropped, added or nested differently." },
  "icu-syntax": { on: true, what: "An ICU message that doesn't parse." },
  "icu-select": { on: true, what: "Select cases that differ from the source's, such as a translated key." },
  plurals: { on: true, what: "Plural forms the language needs (per CLDR) that are missing." },
  "plural-rare": { on: false, what: "Plural forms only rare numbers use (French 'many' for millions); off by default." },
  "plural-unused": { on: true, what: "Plural forms the language never uses." },
  "plural-count": { on: true, what: "A plural form without the number, though it covers many numbers (Russian 'one' is also 21, 31...)." },
  "plural-forms": { on: true, what: "A gettext Plural-Forms header that disagrees with CLDR or with the entries." },
  script: { on: true, what: "Text with none of the language's letters: a translation in the wrong file." },
  "mixed-script": { on: true, what: "A word mixing look-alike Latin, Cyrillic and Greek letters." },
  "bidi-controls": { on: true, what: "Unbalanced bidi embeddings or isolates, and overrides." },
  "rtl-first-strong": { on: true, what: "Right-to-left text that starts with a Latin word or a text placeholder." },
  brackets: { on: true, what: "Brackets stored reversed in right-to-left text." },
  "arabic-letters": { on: true, what: "Arabic letters or digits in Persian, and Persian ones in Arabic." },
  digits: { on: true, what: "One message mixing 0-9 with native digits." },
  "rtl-punctuation": { on: true, what: "Latin ? ; , after Arabic-script text." },
  "persian-zwnj": { on: true, what: "Persian prefixes and suffixes joined with a space instead of a zero-width non-joiner." },
  glossary: { on: true, what: "A term that must stay as is (a brand) changed in the translation." },
  terminology: { on: true, what: "A source term not translated with the approved term." },
  length: { on: true, what: "Longer than the allowed width, or far longer than the source." },
  whitespace: { on: true, what: "Leading or trailing spaces or line breaks that differ from the source." },
};

export interface KeepTerm {
  term: string;
  /** Accepted spellings per locale or language, such as a transliteration. */
  allow?: Record<string, string[]>;
}

export interface Options {
  sourceLocale: string;
  keep: KeepTerm[];
  terms: Record<string, Record<string, string[]>>;
  length: { ratio: number; slack: number } | false;
  maxLength: Record<string, number>;
  allowSame: string[];
  rules: Record<string, RuleLevel>;
}

export function defaultOptions(): Options {
  return { sourceLocale: "en", keep: [], terms: {}, length: { ratio: 2.5, slack: 20 }, maxLength: {}, allowSame: [], rules: {} };
}

// ---- units and their texts --------------------------------------------------------------------

/** Turn i18next suffix keys (files_one, files_other) into one unit with plural forms. */
export function groupSuffixPlurals(cat: Catalog, bases: Set<string>): Catalog {
  if (!["json", "arb", "yaml"].includes(cat.format)) return cat;
  const groups = new Map<string, Unit>();
  const units: Unit[] = [];
  for (const u of cat.units) {
    const m = /^(.*)_(zero|one|two|few|many|other)$/.exec(u.id);
    if (!m || !bases.has(m[1]) || u.text === undefined) { units.push(u); continue; }
    let g = groups.get(m[1]);
    if (!g) {
      g = { id: m[1], forms: {}, line: u.line, flags: ["suffix-plural"] };
      groups.set(m[1], g);
      units.push(g);
    }
    g.forms![m[2]] = u.text;
    g.line = Math.min(g.line, u.line);
  }
  return { ...cat, units };
}

export function suffixBases(cat: Catalog): Set<string> {
  const byBase = new Map<string, Set<string>>();
  for (const u of cat.units) {
    const m = /^(.*)_(zero|one|two|few|many|other)$/.exec(u.id);
    if (!m) continue;
    const s = byBase.get(m[1]) ?? new Set<string>();
    s.add(m[2]);
    byBase.set(m[1], s);
  }
  return new Set([...byBase].filter(([, cats]) => cats.has("other") && cats.size >= 2).map(([b]) => b));
}

function syntaxFor(cat: Catalog, sourceText: string | undefined): Syntax {
  if (["android", "strings", "stringsdict", "xcstrings"].includes(cat.format)) return "printf";
  if (sourceText !== undefined && looksLikeIcu(sourceText)) {
    try {
      parseIcu(sourceText);
      return "icu";
    } catch {
      return "braces";
    }
  }
  return "braces";
}

function graphemes(s: string): number {
  let n = 0;
  for (const _ of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)) n++;
  return n;
}

const stripTags = (s: string) => s.replace(/<\/?[A-Za-z][^<>]*>/g, " ");

function numericToken(t: Token): boolean {
  if (t.kind === "printf") return /[diouxXeEfFgGaA]$/.test(t.conv ?? "");
  return isCount(t);
}

// ---- comparing placeholders ---------------------------------------------------------------------

interface Issue { rule: string; severity: Severity; message: string }

function multiset(keys: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1);
  return m;
}

function nearest(word: string, options: string[]): string | undefined {
  const dist = (a: string, b: string) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    return d[a.length][b.length];
  };
  return options.find((o) => dist(word, o) <= Math.max(2, Math.floor(o.length / 3)));
}

function tagIssues(src: Token[], tgt: Token[]): Issue[] {
  const out: Issue[] = [];
  const s = multiset(src.filter((t) => t.kind === "tag").map((t) => t.key));
  const t = multiset(tgt.filter((t) => t.kind === "tag").map((t) => t.key));
  const lost = [...s].filter(([k, n]) => (t.get(k) ?? 0) < n).map(([k]) => k);
  const gained = [...t].filter(([k, n]) => (s.get(k) ?? 0) < n).map(([k]) => k);
  const name = (k: string) => /^<\/?([^\s>/]+)/.exec(k)![1];
  const describe = (keys: string[]) => {
    const out2: string[] = [];
    const rest = [...keys];
    while (rest.length) {
      const k = rest.shift()!;
      const close = k.startsWith("</") ? -1 : rest.findIndex((x) => x === `</${name(k)}>`);
      if (close >= 0) out2.push(`${k}…${rest.splice(close, 1)[0]}`);
      else out2.push(k);
    }
    return out2;
  };
  for (const k of describe(lost)) out.push({ rule: "tags", severity: "error", message: `drops the tag ${k}` });
  for (const k of describe(gained)) out.push({ rule: "tags", severity: "error", message: `adds the tag ${k}, which the source doesn't have` });
  if (out.length) return out;
  const balanced = (toks: Token[]) => {
    const stack: string[] = [];
    for (const x of toks) {
      if (x.kind !== "tag" || x.key.endsWith("/>")) continue;
      const name = /^<\/?([^\s>/]+)/.exec(x.key)![1];
      if (x.key.startsWith("</")) {
        if (stack.pop() !== name) return false;
      } else stack.push(name);
    }
    return stack.length === 0;
  };
  if (balanced(src) && !balanced(tgt)) out.push({ rule: "tags", severity: "error", message: "the tags are out of order or cross each other" });
  return out;
}

function namedIssues(src: Token[], tgt: Token[], skip: (t: Token) => boolean = () => false): Issue[] {
  const out: Issue[] = [];
  const s = multiset(src.filter((t) => t.kind === "named" && !skip(t)).map((t) => t.key));
  const t = multiset(tgt.filter((t) => t.kind === "named" && !skip(t)).map((t) => t.key));
  const missing = [...s.keys()].filter((k) => !t.has(k));
  const added = [...t.keys()].filter((k) => !s.has(k));
  for (const k of added) {
    const was = nearest(k, missing);
    if (was) {
      missing.splice(missing.indexOf(was), 1);
      out.push({ rule: "placeholders", severity: "error", message: `has ${k} where the source has ${was}` });
    } else out.push({ rule: "placeholders", severity: "error", message: `adds ${k}, which the source doesn't have` });
  }
  for (const k of missing) out.push({ rule: "placeholders", severity: "error", message: `drops ${k}` });
  for (const [k, n] of s) {
    const m = t.get(k);
    if (m !== undefined && m !== n) out.push({ rule: "placeholders", severity: "warning", message: `uses ${k} ${m} time${m === 1 ? "" : "s"}, the source ${n}` });
  }
  return out;
}

const normConv = (c: string) => (c === "i" ? "d" : c);

function printfIssues(src: Token[], tgt: Token[], dropOk?: (t: Token) => boolean): Issue[] {
  const out: Issue[] = [];
  const sp = src.filter((t) => t.kind === "printf");
  const tp = tgt.filter((t) => t.kind === "printf");
  if (sp.length === 0 && tp.length === 0) return out;
  const tNum = tp.filter((t) => t.index !== undefined).length;
  if (tNum > 0 && tNum < tp.length) {
    return [{ rule: "placeholders", severity: "error", message: "mixes numbered (%1$s) and unnumbered (%s) placeholders, which printf doesn't allow" }];
  }
  const sNumbered = sp.length > 0 && sp.every((t) => t.index !== undefined);
  const tNumbered = tp.length > 0 && tNum === tp.length;
  const show = (t: Token) => t.raw;
  if (!sNumbered && !tNumbered && tp.length > 0 || (!sNumbered && !tNumbered)) {
    const sSeq = sp.map((t) => normConv(t.conv!));
    let tSeq = tp.map((t) => normConv(t.conv!));
    // A plural form for a single number may leave out the count, but only if nothing follows it.
    if (dropOk && tp.length === sp.length - 1) {
      const dropped = sp.findIndex((t, i) => tSeq[i] !== normConv(t.conv!));
      const at = dropped < 0 ? sp.length - 1 : dropped;
      if (dropOk(sp[at])) {
        if (at !== sp.length - 1) {
          return [{ rule: "placeholders", severity: "error", message: `leaves out ${sp[at].raw}, so the placeholders after it get the wrong values; number them (%1$d, %2$s) to skip one` }];
        }
        tSeq = [...tSeq, sSeq[at]];
      }
    }
    if (sSeq.join() === tSeq.join()) return out;
    if ([...sSeq].sort().join() === [...tSeq].sort().join()) {
      return [{ rule: "placeholders", severity: "error", message: `${tp.map(show).join(" ")} is in a different order than the source's ${sp.map(show).join(" ")}; unnumbered placeholders fill in order, so the values swap. Number them (%1$s, %2$d) to reorder` }];
    }
    return [{ rule: "placeholders", severity: "error", message: `has ${tp.map(show).join(" ") || "no placeholders"} where the source has ${sp.map(show).join(" ") || "none"}` }];
  }
  if (sNumbered && !tNumbered && tp.length === sp.length && tp.length > 1) {
    const inOrder = [...sp].sort((a, b) => a.index! - b.index!).map((t) => normConv(t.conv!));
    const tSeq = tp.map((t) => normConv(t.conv!));
    if (inOrder.join() !== tSeq.join() && [...inOrder].sort().join() === [...tSeq].sort().join()) {
      return [{ rule: "placeholders", severity: "error", message: `${tp.map(show).join(" ")} lost the numbers of the source's ${sp.map(show).join(" ")}; unnumbered placeholders fill in order, so the values swap` }];
    }
    if (inOrder.join() === tSeq.join()) {
      // Same types in the same order: fine if the words keep the source's order, swapped values if not.
      return [{ rule: "placeholders", severity: "warning", message: `the source numbers its placeholders (${sp.map(show).join(" ")}), the translation doesn't (${tp.map(show).join(" ")}); if the sentence reorders them, the values swap` }];
    }
  }
  const map = (toks: Token[], numbered: boolean) => new Map(toks.map((t, i) => [numbered ? t.index! : i + 1, t]));
  const sm = map(sp, sNumbered);
  const tm = map(tp, tNumbered);
  for (const [i, s] of sm) {
    const t = tm.get(i);
    if (!t) {
      if (dropOk?.(s)) continue;
      out.push({ rule: "placeholders", severity: "error", message: `drops argument ${i} (${s.raw})` });
    } else if (normConv(t.conv!) !== normConv(s.conv!)) {
      out.push({ rule: "placeholders", severity: "error", message: `${t.raw} formats argument ${i} as "${t.conv}", the source as "${s.conv}" (${s.raw}); a wrong type crashes or prints garbage` });
    }
  }
  for (const [i, t] of tm) if (!sm.has(i)) out.push({ rule: "placeholders", severity: "error", message: `${t.raw} refers to argument ${i}, which the source doesn't pass` });
  return out;
}

// ---- ICU ----------------------------------------------------------------------------------------

function icuPieces(nodes: IcuNode[]): string[] {
  const top = summarize(nodes.filter((n) => n.type === "text" || n.type === "arg" || n.type === "pound")).text;
  const out = [top];
  const walk = (ns: IcuNode[]) => {
    for (const n of ns) {
      if (n.type === "plural" || n.type === "select") {
        for (const body of n.options.values()) {
          out.push(summarize(body.filter((b) => b.type !== "plural" && b.type !== "select")).text);
          walk(body);
        }
      }
    }
  };
  walk(nodes);
  return out.filter((p) => p.trim());
}

/** What decides the direction of an ICU message: the first strong letter or a text argument. */
function icuLeading(nodes: IcuNode[]): ReturnType<typeof firstStrong> {
  for (const n of nodes) {
    if (n.type === "text") {
      const r = firstStrong(stripTags(n.value), []);
      if (r) return r;
    } else if (n.type === "pound") continue;
    else if (n.type === "arg") {
      if (/^(number|ordinal|spellout|duration)/.test(n.format ?? "")) continue;
      return { raw: `{${n.name}}`, numeric: false };
    } else {
      const other = n.options.get("other");
      if (other) {
        const r = icuLeading(other);
        if (r) return r;
      }
      return undefined;
    }
  }
  return undefined;
}

function icuArgs(nodes: IcuNode[]): { args: Map<string, number>; pounds: number } {
  const args = new Map<string, number>();
  let pounds = 0;
  const walk = (ns: IcuNode[]) => {
    for (const n of ns) {
      if (n.type === "arg") args.set(n.name, (args.get(n.name) ?? 0) + 1);
      else if (n.type === "pound") pounds++;
      else if (n.type === "plural" || n.type === "select") {
        args.set(n.name, (args.get(n.name) ?? 0) + 1);
        // Branch contents are compared branch by branch.
      }
    }
  };
  walk(nodes);
  return { args, pounds };
}

function deepArgs(nodes: IcuNode[]): Set<string> {
  return new Set(summarize(nodes).args);
}

function icuIssues(src: IcuNode[], tgt: IcuNode[], locale: string, opts: { extraAllowed: string[] }): Issue[] {
  const out: Issue[] = [];
  const sArgs = deepArgs(src);
  const tArgs = deepArgs(tgt);
  for (const a of sArgs) if (!tArgs.has(a)) {
    const added = [...tArgs].filter((x) => !sArgs.has(x));
    const was = nearest(a, added);
    out.push({ rule: "placeholders", severity: "error", message: was ? `has {${was}} where the source has {${a}}` : `drops {${a}}` });
  }
  for (const a of tArgs) if (!sArgs.has(a) && !nearest(a, [...sArgs].filter((x) => !tArgs.has(x)))) {
    out.push({ rule: "placeholders", severity: "error", message: `adds {${a}}, which the source doesn't have` });
  }

  const findIn = (nodes: IcuNode[], name: string, type: string): IcuNode | undefined => {
    for (const n of nodes) {
      if ((n.type === "plural" || n.type === "select") && n.name === name && n.type === type) return n;
      if (n.type === "plural" || n.type === "select") for (const b of n.options.values()) { const r = findIn(b, name, type); if (r) return r; }
    }
    return undefined;
  };

  const visit = (nodes: IcuNode[], path: string) => {
    for (const n of nodes) {
      if (n.type !== "plural" && n.type !== "select") continue;
      const s = findIn(src, n.name, n.type) as Extract<IcuNode, { type: "plural" | "select" }> | undefined;
      const keys = [...n.options.keys()];
      if (n.type === "select") {
        if (s) {
          const sKeys = [...s.options.keys()];
          for (const k of keys) if (!sKeys.includes(k)) {
            out.push({ rule: "icu-select", severity: "error", message: `{${n.name}, select} has the case "${k}", which the app never passes (the source's cases: ${sKeys.join(", ")}); that text is never shown` });
          }
          for (const k of sKeys) if (!keys.includes(k)) {
            out.push({ rule: "icu-select", severity: "warning", message: `{${n.name}, select} has no "${k}" case; it falls back to "other"` });
          }
        }
      } else {
        for (const p of checkForms(keys, locale, n.ordinal, opts.extraAllowed)) out.push({ rule: p.rule, severity: p.rule === "plurals" ? "error" : "warning", message: `{${n.name}, ${n.ordinal ? "selectordinal" : "plural"}}: ${p.message}` });
      }
      for (const [k, body] of n.options) {
        const ref = s?.options.get(k) ?? s?.options.get("other");
        if (ref) {
          const want = deepArgs(ref);
          const have = deepArgs(body);
          for (const a of want) if (!have.has(a) && tArgs.has(a)) {
            out.push({ rule: "placeholders", severity: "error", message: `the "${k}" case of {${n.name}} drops {${a}}` });
          }
          if (n.type === "plural") {
            const refPound = icuArgs(ref).pounds > 0 || want.has(n.name);
            const hasPound = icuArgs(body).pounds > 0 || have.has(n.name);
            const exact = new Set(keys.filter((x) => x.startsWith("=")).map((x) => Number(x.slice(1))));
            const covers = /^=/.test(k) ? [] : otherNumbers(locale, k, n.ordinal).filter((x) => !exact.has(x));
            if (refPound && !hasPound && supported(locale) && covers.length > 1) {
              out.push({ rule: "plural-count", severity: "error", message: `the "${k}" case of {${n.name}} has no #, but in ${languageName(locale)} it covers ${examples(covers)}; they would all read the same` });
            }
          }
        }
        visit(body, `${path}${n.name}=${k}/`);
      }
    }
  };
  visit(tgt, "");
  return out;
}

// ---- text checks ---------------------------------------------------------------------------------

function wordRe(term: string): RegExp {
  const esc = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, "u");
}

function forLocale<T>(map: Record<string, T> | undefined, locale: string): T | undefined {
  if (!map) return undefined;
  return map[locale] ?? map[locale.replace("_", "-")] ?? map[language(locale)];
}

function glossaryIssues(srcVisible: string, tgtVisible: string, locale: string, opts: Options): Issue[] {
  const out: Issue[] = [];
  for (const k of opts.keep) {
    if (!wordRe(k.term).test(srcVisible)) continue;
    const ok = [k.term, ...(forLocale(k.allow, locale) ?? [])];
    if (!ok.some((v) => tgtVisible.includes(v))) {
      out.push({ rule: "glossary", severity: "error", message: `"${k.term}" must stay as is${ok.length > 1 ? ` (or ${ok.slice(1).map((v) => `"${v}"`).join(", ")})` : ""}; the translation changes it` });
    }
  }
  const terms = forLocale(opts.terms, locale);
  if (terms) {
    for (const [term, wanted] of Object.entries(terms)) {
      if (!new RegExp(wordRe(term).source, "iu").test(srcVisible)) continue;
      const list = Array.isArray(wanted) ? wanted : [wanted];
      if (!list.some((w) => tgtVisible.toLowerCase().includes(w.toLowerCase()))) {
        out.push({ rule: "terminology", severity: "warning", message: `"${term}" should be translated as ${list.map((w) => `"${w}"`).join(" or ")}` });
      }
    }
  }
  return out;
}

function keepTerms(opts: Options, locale: string): string[] {
  return opts.keep.flatMap((k) => [k.term, ...(forLocale(k.allow, locale) ?? [])]);
}

interface Piece {
  raw: string;
  visible: string;
  leading: ReturnType<typeof firstStrong>;
}

function piecesOf(text: string, syntax: Syntax, nodes: IcuNode[] | undefined): Piece[] {
  if (nodes) {
    return icuPieces(nodes).map((p, i) => ({ raw: p, visible: stripTags(p), leading: i === 0 ? icuLeading(nodes) : firstStrong(stripTags(p), []) }));
  }
  const toks = tokens(text, syntax);
  return [{
    raw: text,
    visible: stripTags(stripTokens(text, toks)),
    leading: firstStrong(text, toks.filter((t) => t.kind !== "tag").map((t) => ({ raw: t.raw, at: t.at, numeric: numericToken(t) }))),
  }];
}

function textIssues(target: Piece[], source: Piece[] | undefined, locale: string, opts: Options, sameAsSource: boolean): Issue[] {
  const out: Issue[] = [];
  const keep = keepTerms(opts, locale);
  const rtl = isRtl(locale);
  const srcVisible = source?.map((p) => p.visible).join(" ") ?? "";
  for (const p of target) {
    out.push(...bidiIssues(p.raw));
    if (!sameAsSource) out.push(...scriptIssues(visibleWords(p.visible, keep), locale));
    if (rtl) out.push(...rtlIssues(p.raw, visibleWords(p.visible, keep), locale, p.leading, srcVisible));
  }
  if (source) out.push(...glossaryIssues(srcVisible, target.map((p) => p.visible).join(" "), locale, opts));
  return out;
}

function lengthIssues(target: string, source: string | undefined, max: number | undefined, opts: Options): Issue[] {
  const n = graphemes(stripTags(target));
  if (max !== undefined && n > max) return [{ rule: "length", severity: "error", message: `${n} characters; the limit is ${max}` }];
  if (opts.length && source !== undefined) {
    const s = graphemes(stripTags(source));
    if (n > Math.max(s * opts.length.ratio, s + opts.length.slack)) {
      return [{ rule: "length", severity: "warning", message: `${n} characters against the source's ${s}; check it fits` }];
    }
  }
  return [];
}

function whitespaceIssues(target: string, source: string): Issue[] {
  const out: Issue[] = [];
  const lead = (s: string) => /^\s/.test(s);
  const trail = (s: string) => /\s$/.test(s);
  if (lead(source) !== lead(target)) out.push({ rule: "whitespace", severity: "warning", message: lead(source) ? "the source starts with a space or line break, the translation doesn't" : "starts with a space or line break the source doesn't have" });
  if (trail(source) !== trail(target)) out.push({ rule: "whitespace", severity: "warning", message: trail(source) ? "the source ends with a space or line break, the translation doesn't" : "ends with a space or line break the source doesn't have" });
  const nl = (s: string) => (s.match(/\n/g) ?? []).length;
  if (nl(source) !== nl(target)) out.push({ rule: "whitespace", severity: "warning", message: `${nl(target)} line breaks, the source ${nl(source)}` });
  return out;
}

function untranslatedIssue(same: boolean, sourceVisible: string, locale: string, sourceLocale: string, id: string, opts: Options): Issue[] {
  if (!same || opts.allowSame.includes(id)) return [];
  // Letters are counted without the kept terms (a message that is only "Acme" is fine as is),
  // words with them ("Notes by Acme" is three words).
  const visible = visibleWords(sourceVisible, keepTerms(opts, locale));
  const counts = scriptCounts(visible);
  if ([...counts.values()].reduce((a, b) => a + b, 0) < 2) return [];
  if (language(locale) === language(sourceLocale)) return [];
  // One word is often kept on purpose (OK, Email, PDF), in any script.
  const words = visibleWords(sourceVisible).match(/[\p{L}\p{M}]{2,}/gu)?.length ?? 0;
  if (words < 2) return [];
  const [main] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (!expectedScripts(locale).includes(main[0])) {
    return [{ rule: "untranslated", severity: "error", message: "still the source text" }];
  }
  return words >= 3 ? [{ rule: "untranslated", severity: "warning", message: "the same as the source; not translated yet?" }] : [];
}

const longest = (pieces: Piece[]) => pieces.reduce((a, p) => (graphemes(p.raw) > graphemes(a) ? p.raw : a), "");

// ---- per unit ------------------------------------------------------------------------------------

function displayId(id: string): string {
  return id.replace("\u0004", " | ");
}

interface Ctx {
  cat: Catalog;
  opts: Options;
  sourceLocale: string;
  push: (unit: Unit, issues: Issue[]) => void;
  pluralFn?: PluralFn;
  /** The Plural-Forms header itself is wrong: entries with a different number of forms are reported there. */
  headerWrong?: boolean;
}

const isCountTok = (t: Token) => numericToken(t) && (t.kind === "printf" || isCount(t));

/** Compare one plural form with its source form: placeholders, the count, text. */
function formIssues(ctx: Ctx, unit: Unit, label: string, text: string, ref: string, refOther: string, syntax: Syntax, single: boolean, covers: number[]): Issue[] {
  const { cat, opts } = ctx;
  const locale = cat.locale;
  const out: Issue[] = [];
  const st = tokens(ref, syntax);
  const so = tokens(refOther, syntax);
  const tt = tokens(text, syntax);
  // A count placeholder of the wrong type still holds the number's place; "placeholders" reports the type.
  const printfs = (ts: Token[]) => ts.filter((t) => t.kind === "printf").length;
  const tHasCount = tt.some(isCountTok) || (so.some((t) => t.kind === "printf" && isCountTok(t)) && printfs(tt) >= printfs(so));
  if (so.some(isCountTok) && !tHasCount && !single && covers.length > 1) {
    out.push({ rule: "plural-count", severity: "error", message: `${label} has no number, but ${supported(locale) && cat.format !== "po" ? `in ${languageName(locale)} it` : "it"} covers ${examples(covers)}; they would all read the same` });
  }
  // Compare with the "other" form when this category's source form spells the number out.
  const base = st.some(isCountTok) || !tHasCount ? st : so;
  if (!unit.flags?.includes("no-format")) out.push(...printfIssues(base, tt, (t) => single && isCountTok(t)));
  out.push(...namedIssues(base, tt, isCountTok), ...tagIssues(base, tt));
  const pieces = piecesOf(text, syntax, undefined);
  const refPieces = piecesOf(ref, syntax, undefined);
  const same = text.trim() === ref.trim();
  out.push(...untranslatedIssue(same, refPieces[0].visible, locale, cat.sourceLocale ?? ctx.sourceLocale, unit.id, opts));
  out.push(...textIssues(pieces, refPieces, locale, opts, same));
  out.push(...whitespaceIssues(text, ref));
  out.push(...lengthIssues(text, ref, unit.maxWidth ?? opts.maxLength[unit.id], opts));
  return out.map((i) => (i.message.startsWith(label) || !label ? i : { ...i, message: `${label}: ${i.message}` }));
}

function checkUnit(ctx: Ctx, unit: Unit, src: Unit | undefined): void {
  const { cat, opts } = ctx;
  const locale = cat.locale;
  const standalone = src === undefined && unit.source === undefined && unit.sourceForms === undefined;
  const srcForms = src ? src.forms : unit.sourceForms;
  const srcText = (src ? src.text : unit.source) ?? (cat.format === "stringsdict" ? undefined : srcForms?.other);
  const issues: Issue[] = [];
  const flags = unit.flags ?? [];
  // i18next, Rails and Apple use a "zero" form for 0 in every language, not only where CLDR has one.
  const extraAllowed = flags.includes("suffix-plural") || ["yaml", "stringsdict", "xcstrings"].includes(cat.format) ? ["zero"] : [];
  const max = unit.maxWidth ?? opts.maxLength[unit.id];
  const hasForms = unit.forms !== undefined && Object.keys(unit.forms).length > 0;

  if (flags.includes("fuzzy")) issues.push({ rule: "fuzzy", severity: "warning", message: "marked fuzzy; msgfmt leaves it out, so users see the source text" });
  if (flags.includes("untranslated-state")) issues.push({ rule: "untranslated", severity: "warning", message: "marked as not translated yet" });

  if (unit.text === undefined && !hasForms) {
    if (!standalone) issues.push({ rule: "missing", severity: "warning", message: "no translation" });
    ctx.push(unit, issues);
    return;
  }

  // ---- a simple string, an ICU message, or the format string of a .stringsdict entry ----
  if (unit.text !== undefined && (!hasForms || cat.format === "stringsdict")) {
    const text = unit.text;
    const syntax = syntaxFor(cat, srcText ?? text);
    if (text === "" && !standalone) {
      const soft = cat.format === "po" || cat.format.startsWith("xliff");
      issues.push(soft ? { rule: "untranslated", severity: "warning", message: "not translated yet (empty)" } : { rule: "empty", severity: "error", message: "the translation is empty, so nothing shows" });
      ctx.push(unit, issues);
      return;
    }
    let nodes: IcuNode[] | undefined;
    let srcNodes: IcuNode[] | undefined;
    if (syntax === "icu") {
      try {
        nodes = parseIcu(text);
      } catch (e) {
        if (!(e instanceof IcuError)) throw e;
        issues.push({ rule: "icu-syntax", severity: "error", message: `ICU syntax: ${e.message} (at character ${e.offset + 1})` });
      }
      if (srcText !== undefined && !standalone) {
        try {
          srcNodes = parseIcu(srcText);
        } catch {
          srcNodes = undefined;
        }
      }
    }
    const pieces = piecesOf(text, syntax, nodes);
    const srcPieces = srcText !== undefined && !standalone ? piecesOf(srcText, syntax, srcNodes) : undefined;
    const same = srcText !== undefined && !standalone && text.trim() === srcText.trim();

    if (nodes && (standalone || !srcNodes)) {
      issues.push(...icuIssues(nodes, nodes, locale, { extraAllowed }).filter((i) => i.rule.startsWith("plural")));
    }
    if (srcText !== undefined && srcPieces) {
      issues.push(...untranslatedIssue(same, srcPieces.map((p) => p.visible).join(" "), locale, cat.sourceLocale ?? ctx.sourceLocale, unit.id, opts));
      if (nodes && srcNodes) issues.push(...icuIssues(srcNodes, nodes, locale, { extraAllowed }));
      if (syntax !== "icu" || (nodes && srcNodes)) {
        const st = tokens(srcText, syntax);
        const tt = tokens(text, syntax);
        if (!flags.includes("no-format")) issues.push(...printfIssues(st, tt));
        issues.push(...namedIssues(st, tt), ...tagIssues(st, tt));
      }
      issues.push(...whitespaceIssues(text, srcText));
      issues.push(...lengthIssues(longest(pieces), longest(srcPieces), max, opts));
    } else if (max !== undefined) issues.push(...lengthIssues(longest(pieces), undefined, max, opts));
    issues.push(...textIssues(pieces, srcPieces, locale, opts, same));
    if (cat.format !== "stringsdict" || !hasForms) {
      ctx.push(unit, issues);
      return;
    }
  }

  // ---- plural forms (Android, Apple, gettext, i18next suffixes, YAML maps, String Catalogs) ----
  const forms = unit.forms ?? {};
  if (cat.format === "po") {
    checkPoForms(ctx, unit, forms, srcForms ?? {}, issues, standalone);
    return;
  }
  const split = (record: Record<string, string>) => {
    const groups = new Map<string, Map<string, string>>(); // variable -> category -> text
    for (const [k, v] of Object.entries(record)) {
      const dot = cat.format === "stringsdict" ? k.lastIndexOf(".") : -1;
      const variable = dot > 0 ? k.slice(0, dot) : "";
      const g = groups.get(variable) ?? new Map<string, string>();
      g.set(dot > 0 ? k.slice(dot + 1) : k, v);
      groups.set(variable, g);
    }
    return groups;
  };
  const groups = split(forms);
  const srcGroups = srcForms ? split(srcForms) : srcText !== undefined ? new Map([["", new Map([["other", srcText]])]]) : new Map<string, Map<string, string>>();
  const syntax = syntaxFor(cat, srcGroups.get("")?.get("other") ?? [...groups.values()][0]?.get("other"));
  for (const [variable, g] of groups) {
    const label = variable ? `%#@${variable}@` : "";
    for (const p of checkForms([...g.keys()], locale, false, extraAllowed)) {
      issues.push({ rule: p.rule, severity: p.rule === "plurals" ? "error" : "warning", message: label ? `${label}: ${p.message}` : p.message });
    }
    const sg = srcGroups.get(variable);
    const sOther = sg?.get("other");
    for (const [category, text] of g) {
      const formLabel = label ? `${label} "${category}" form` : `the "${category}" form`;
      if (text === "" && !standalone) {
        issues.push({ rule: "empty", severity: "error", message: `${formLabel} is empty` });
        continue;
      }
      const ref = sg?.get(category) ?? sOther;
      if (ref !== undefined && sOther !== undefined && !standalone) {
        const single = singleNumber(locale, category);
        const covers = supported(locale) ? otherNumbers(locale, category) : [];
        issues.push(...formIssues(ctx, unit, formLabel, text, ref, sOther, syntax, single, covers));
      } else {
        issues.push(...textIssues(piecesOf(text, syntax, undefined), undefined, locale, opts, false));
      }
    }
  }
  ctx.push(unit, issues);
}

function checkPoForms(ctx: Ctx, unit: Unit, forms: Record<string, string>, srcForms: Record<string, string>, issues: Issue[], standalone: boolean): void {
  const { cat } = ctx;
  const fn = ctx.pluralFn;
  const nplurals = cat.pluralForms?.nplurals;
  const syntax = syntaxFor(cat, srcForms.other);
  const n = Object.keys(forms).length;
  if (nplurals !== undefined && n !== nplurals && n > 0 && !ctx.headerWrong) {
    issues.push({ rule: "plural-forms", severity: "error", message: `${n} plural forms; the Plural-Forms header says nplurals=${nplurals}` });
  }
  for (const [idx, text] of Object.entries(forms)) {
    const i = Number(idx);
    const formLabel = `form [${i}]`;
    if (text === "") {
      issues.push({ rule: "untranslated", severity: "warning", message: `${formLabel} is not translated yet (empty)` });
      continue;
    }
    const covers = fn ? gettextIntegers(fn, i) : i === 0 ? [1] : [0, 2, 3];
    const ref = covers.includes(1) ? srcForms.one : srcForms.other;
    if (ref === undefined || standalone) continue;
    issues.push(...formIssues(ctx, unit, formLabel, text, ref, srcForms.other ?? ref, syntax, covers.length <= 1, covers));
  }
  ctx.push(unit, issues);
}

// ---- catalogs ------------------------------------------------------------------------------------

export interface Family {
  key: string;
  source?: Catalog;
  targets: Catalog[];
}

function dedupe(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = `${i.rule}|${i.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function applyLevels(findings: Finding[], rules: Record<string, RuleLevel>): Finding[] {
  const out: Finding[] = [];
  for (const f of findings) {
    const level = rules[f.rule] ?? (RULES[f.rule]?.on === false ? "off" : undefined);
    if (level === "off") continue;
    out.push(level ? { ...f, severity: level } : f);
  }
  return out;
}

function listIds(ids: string[]): string {
  const shown = ids.slice(0, 5).map((i) => `"${displayId(i)}"`).join(", ");
  return ids.length > 5 ? `${shown} and ${ids.length - 5} more` : shown;
}

/** Check one catalog against its source catalog (or on its own when the units carry their source). */
export function checkCatalog(cat: Catalog, source: Catalog | undefined, opts: Options): Finding[] {
  const findings: Finding[] = [...cat.problems];
  const at = (unit: Unit) => ({ file: cat.file, line: unit.line, locale: cat.locale, id: displayId(unit.id) });
  const ctx: Ctx = {
    cat, opts, sourceLocale: cat.sourceLocale ?? opts.sourceLocale,
    push: (unit, issues) => { for (const i of dedupe(issues)) findings.push(finding(i.rule, i.severity, at(unit), i.message)); },
  };

  if (cat.format === "po") {
    const hasPlural = cat.units.some((u) => u.forms);
    if (cat.pluralForms) {
      try {
        const p = parsePluralForms(`nplurals=${cat.pluralForms.nplurals}; plural=${cat.pluralForms.expr};`);
        ctx.pluralFn = p.fn;
        const problems = comparePluralForms(p.fn, p.nplurals, cat.locale);
        ctx.headerWrong = problems.some((h) => h.severity === "error");
        const off = cat.units.filter((u) => u.forms && Object.keys(u.forms).length !== p.nplurals).length;
        for (const h of problems) {
          const note = h.severity === "error" && off ? ` (${off} plural entr${off === 1 ? "y has" : "ies have"} a different number of forms)` : "";
          findings.push(finding("plural-forms", h.severity, { file: cat.file, line: cat.pluralForms.line, locale: cat.locale, id: "" }, `Plural-Forms: ${h.message}${note}`));
        }
      } catch (e) {
        findings.push(finding("plural-forms", "error", { file: cat.file, line: cat.pluralForms.line, locale: cat.locale, id: "" }, `Plural-Forms: ${(e as Error).message}`));
      }
    } else if (hasPlural) {
      findings.push(finding("plural-forms", "error", { file: cat.file, line: 1, locale: cat.locale, id: "" }, "plural entries but no Plural-Forms header; gettext then uses English rules (n != 1)"));
    }
  }

  let target = cat;
  let src = source;
  if (source && source !== cat) {
    const bases = new Set([...suffixBases(source), ...suffixBases(cat)]);
    src = groupSuffixPlurals(source, bases);
    target = groupSuffixPlurals(cat, bases);
  } else {
    target = groupSuffixPlurals(cat, suffixBases(cat));
  }

  const srcById = new Map((src && src !== cat ? src.units : []).map((u) => [u.id, u]));
  for (const unit of target.units) {
    const s = srcById.get(unit.id);
    if (src && src !== cat && !s && unit.source === undefined) continue; // reported as extra
    checkUnit(ctx, unit, s);
  }
  if (src && src !== cat) {
    const have = new Set(target.units.map((u) => u.id));
    const missing = src.units.filter((u) => !have.has(u.id)).map((u) => u.id);
    const extra = target.units.filter((u) => !srcById.has(u.id) && u.source === undefined);
    if (missing.length) {
      findings.push(finding("missing", "warning", { file: cat.file, line: 1, locale: cat.locale, id: "" },
        `${missing.length} key${missing.length === 1 ? "" : "s"} from ${src.file} not translated: ${listIds(missing)}`));
    }
    for (const u of extra) {
      findings.push(finding("extra", "warning", at(u), `"${displayId(u.id)}" is not in ${src.file} any more`));
    }
  }
  return applyLevels(findings, opts.rules);
}

export function checkFamilies(families: Family[], opts: Options): Finding[] {
  const out: Finding[] = [];
  for (const f of families) {
    if (f.source) out.push(...checkCatalog(f.source, undefined, opts));
    for (const t of f.targets) out.push(...checkCatalog(t, f.source, opts));
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));
}

