// Plural forms per CLDR (through the Intl.PluralRules that ships with Node's ICU), and the gettext
// Plural-Forms header checked against it by evaluating the C expression over 0..2000.

export const CATEGORY_ORDER = ["zero", "one", "two", "few", "many", "other"];

// Whole numbers a UI is likely to show. A category none of them reach (French "many" is only for
// exact millions) falls back to "other" harmlessly, so it is "rare" rather than required.
const SAMPLE: number[] = [...Array.from({ length: 2001 }, (_, n) => n), 10_000, 25_000, 100_000, 999_999];

const cache = new Map<string, Map<string, number[]>>();

export function supported(locale: string): boolean {
  try {
    return Intl.PluralRules.supportedLocalesOf([locale]).length > 0;
  } catch {
    return false;
  }
}

export function categories(locale: string, ordinal = false): string[] {
  const cats = new Intl.PluralRules(locale, { type: ordinal ? "ordinal" : "cardinal" }).resolvedOptions().pluralCategories as string[];
  return CATEGORY_ORDER.filter((c) => cats.includes(c));
}

/** The sampled whole numbers in each category. */
export function integers(locale: string, ordinal = false): Map<string, number[]> {
  const key = `${locale}|${ordinal}`;
  let m = cache.get(key);
  if (!m) {
    const rules = new Intl.PluralRules(locale, { type: ordinal ? "ordinal" : "cardinal" });
    m = new Map(categories(locale, ordinal).map((c) => [c, [] as number[]]));
    for (const n of SAMPLE) m.get(rules.select(n))?.push(n);
    cache.set(key, m);
  }
  return m;
}

export function examples(nums: number[], max = 4): string {
  const shown = nums.slice(0, max).map(String);
  return nums.length > max ? `${shown.join(", ")}…` : shown.join(", ");
}

export interface FormProblem {
  rule: "plurals" | "plural-rare" | "plural-unused";
  category: string;
  message: string;
}

/**
 * Check which categories a set of plural forms covers. `keys` are CLDR categories and exact
 * matches like "=0" (ICU) or "zero" used as an i18next special; exact keys count as covering a
 * category when they cover every sampled number in it (English "one" is only 1, so "=1" does).
 */
export function checkForms(keys: string[], locale: string, ordinal = false, extraAllowed: string[] = []): FormProblem[] {
  if (!supported(locale)) return [];
  const out: FormProblem[] = [];
  const nums = integers(locale, ordinal);
  const exact = new Set(keys.filter((k) => /^=\d+$/.test(k)).map((k) => Number(k.slice(1))));
  const name = languageName(locale);
  const needed: [string, number[]][] = [];
  for (const [cat, list] of nums) {
    if (keys.includes(cat)) continue;
    if (cat !== "other" && list.length > 0 && list.every((n) => exact.has(n))) continue;
    if (cat === "other") {
      out.push({ rule: "plurals", category: cat, message: `no "other" form; every plural needs one` });
    } else if (list.length > 0) {
      needed.push([cat, list]);
    } else {
      out.push({ rule: "plural-rare", category: cat, message: `no "${cat}" form, which ${name} uses only for numbers like ${rareExample(locale, cat, ordinal)}` });
    }
  }
  if (needed.length) {
    const parts = needed.map(([c, list]) => `"${c}" (${examples(list, 3)})`);
    const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
    const one = needed.length === 1;
    out.unshift({
      rule: "plurals",
      category: needed.map(([c]) => c).join(","),
      message: `${name} needs the ${list} form${one ? "" : "s"}; without ${one ? "it" : "them"} those numbers get the "other" wording`,
    });
  }
  const valid = new Set(nums.keys());
  for (const k of keys) {
    if (valid.has(k) || /^=-?\d+(\.\d+)?$/.test(k) || extraAllowed.includes(k)) continue;
    if (CATEGORY_ORDER.includes(k)) out.push({ rule: "plural-unused", category: k, message: `${name} never uses the "${k}" form; it is dead text` });
    else out.push({ rule: "plurals", category: k, message: `"${k}" is not a plural category (zero, one, two, few, many, other)` });
  }
  return out;
}

function rareExample(locale: string, cat: string, ordinal: boolean): string {
  const rules = new Intl.PluralRules(locale, { type: ordinal ? "ordinal" : "cardinal" });
  for (const n of [1e6, 2e6, 0.5, 1.5, 0.1, 2.5]) if (rules.select(n) === cat) return n >= 1e6 ? n.toLocaleString("en") : String(n);
  return "rare cases";
}

/** True when a category holds at most one sampled whole number, so its text may spell it out. */
export function singleNumber(locale: string, category: string, ordinal = false): boolean {
  if (/^=/.test(category)) return true;
  if (!supported(locale)) return category === "one" || category === "zero" || category === "two";
  const list = integers(locale, ordinal).get(category);
  return list === undefined || list.length <= 1;
}

export function otherNumbers(locale: string, category: string, ordinal = false): number[] {
  return integers(locale, ordinal).get(category) ?? [];
}

export function languageName(locale: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language", fallback: "code" }).of(locale) ?? locale;
  } catch {
    return locale;
  }
}

// ---- gettext Plural-Forms -------------------------------------------------------------------

export type PluralFn = (n: number) => number;

/** Parse "nplurals=3; plural=(n==1 ? 0 : ...);" into a function. Throws Error with a reason. */
export function parsePluralForms(header: string): { nplurals: number; expr: string; fn: PluralFn } {
  const np = /nplurals\s*=\s*(\d+)/.exec(header);
  const pl = /plural\s*=\s*([^;]+);?/.exec(header.replace(/nplurals\s*=\s*\d+\s*;?/, ""));
  if (!np) throw new Error("no nplurals=N");
  if (!pl) throw new Error("no plural=EXPRESSION");
  const expr = pl[1].trim();
  return { nplurals: Number(np[1]), expr, fn: compile(expr) };
}

type Tok = { t: "num"; v: number } | { t: "n" } | { t: "op"; v: string };

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  const re = /\s*(?:(\d+)|(n)\b|(\|\||&&|==|!=|<=|>=|[-+*/%<>!?:()]))/y;
  let i = 0;
  while (i < src.length) {
    if (/^\s*$/.test(src.slice(i))) break;
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m) throw new Error(`can't read "${src.slice(i, i + 10)}"`);
    if (m[1] !== undefined) out.push({ t: "num", v: Number(m[1]) });
    else if (m[2]) out.push({ t: "n" });
    else out.push({ t: "op", v: m[3] });
    i = re.lastIndex;
  }
  return out;
}

const BINARY: Record<string, [number, (a: number, b: number) => number]> = {
  "||": [1, (a, b) => +(a !== 0 || b !== 0)],
  "&&": [2, (a, b) => +(a !== 0 && b !== 0)],
  "==": [3, (a, b) => +(a === b)],
  "!=": [3, (a, b) => +(a !== b)],
  "<": [4, (a, b) => +(a < b)],
  ">": [4, (a, b) => +(a > b)],
  "<=": [4, (a, b) => +(a <= b)],
  ">=": [4, (a, b) => +(a >= b)],
  "+": [5, (a, b) => a + b],
  "-": [5, (a, b) => a - b],
  "*": [6, (a, b) => a * b],
  "/": [6, (a, b) => { if (b === 0) throw new Error("division by zero"); return Math.trunc(a / b); }],
  "%": [6, (a, b) => { if (b === 0) throw new Error("modulo by zero"); return a % b; }],
};

function compile(src: string): PluralFn {
  const toks = lex(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => { const t = peek(); return t !== undefined && t.t === "op" && t.v === v; };
  const expect = (v: string) => { if (!isOp(v)) throw new Error(`expected "${v}"`); p++; };

  const primary = (): PluralFn => {
    const t = toks[p++];
    if (!t) throw new Error("the expression ends early");
    if (t.t === "num") { const v = t.v; return () => v; }
    if (t.t === "n") return (n) => n;
    if (t.v === "(") { const e = ternary(); expect(")"); return e; }
    if (t.v === "!") { const e = primary(); return (n) => +(e(n) === 0); }
    if (t.v === "-") { const e = primary(); return (n) => -e(n); }
    throw new Error(`unexpected "${t.v}"`);
  };
  const binary = (minPrec: number): PluralFn => {
    let left = primary();
    for (;;) {
      const t = peek();
      if (!t || t.t !== "op" || !(t.v in BINARY)) return left;
      const [prec, f] = BINARY[t.v];
      if (prec < minPrec) return left;
      p++;
      const right = binary(prec + 1);
      const l = left;
      left = (n) => f(l(n), right(n));
    }
  };
  const ternary = (): PluralFn => {
    const cond = binary(1);
    if (!isOp("?")) return cond;
    p++;
    const a = ternary();
    expect(":");
    const b = ternary();
    return (n) => (cond(n) !== 0 ? a(n) : b(n));
  };
  const fn = ternary();
  if (p < toks.length) throw new Error(`unexpected "${(toks[p] as { v?: string }).v ?? "n"}"`);
  return fn;
}

export interface HeaderProblem {
  severity: "error" | "warning";
  message: string;
}

/** Compare a gettext header with CLDR over 0..2000: wrong indexes, merged or split categories. */
export function comparePluralForms(fn: PluralFn, nplurals: number, locale: string): HeaderProblem[] {
  const out: HeaderProblem[] = [];
  const name = languageName(locale);
  const indexOf = new Map<number, number>();
  for (let n = 0; n <= 2000; n++) {
    let i: number;
    try {
      i = fn(n);
    } catch (e) {
      return [{ severity: "error", message: `the plural expression fails for n=${n}: ${(e as Error).message}` }];
    }
    if (!Number.isInteger(i) || i < 0 || i >= nplurals) {
      return [{ severity: "error", message: `the plural expression gives ${i} for n=${n}, outside 0..${nplurals - 1} (nplurals=${nplurals})` }];
    }
    indexOf.set(n, i);
  }
  const used = new Set(indexOf.values());
  for (let i = 0; i < nplurals; i++) {
    if (!used.has(i)) out.push({ severity: "warning", message: `form [${i}] is never chosen for 0..2000 (nplurals=${nplurals} may be too high)` });
  }
  if (!supported(locale)) return out;

  const rules = new Intl.PluralRules(locale);
  const byIndex = new Map<number, Map<string, number[]>>();
  const byCat = new Map<string, Set<number>>();
  for (const [n, i] of indexOf) {
    const c = rules.select(n);
    const cats = byIndex.get(i) ?? new Map<string, number[]>();
    byIndex.set(i, cats);
    const list = cats.get(c) ?? [];
    list.push(n);
    cats.set(c, list);
    const set = byCat.get(c) ?? new Set<number>();
    set.add(i);
    byCat.set(c, set);
  }
  const crossing = [...byIndex.values()].some((cats) => cats.size > 1) && [...byCat.values()].some((s) => s.size > 1);
  if (crossing) {
    // Numbers outside the main category of their form. French "n != 1" misplaces only 0
    // ("0 fichiers"), a style slip; Russian "n != 1" misplaces hundreds.
    let misplaced = 0;
    for (const cats of byIndex.values()) {
      const sizes = [...cats.values()].map((ns) => ns.length).sort((a, b) => b - a);
      misplaced += sizes.slice(1).reduce((a, b) => a + b, 0);
    }
    const bad = [...byIndex.entries()].find(([, cats]) => cats.size > 1);
    const detail = bad ? [...bad[1].entries()].map(([c, ns]) => `${c}: ${examples(ns, 3)}`).join("; ") : "";
    out.push({
      severity: misplaced <= 2 ? "warning" : "error",
      message: `the plural expression doesn't follow ${name} plural rules: form [${bad?.[0]}] mixes ${detail}`,
    });
    return out;
  }
  for (const [i, cats] of byIndex) {
    if (cats.size < 2) continue;
    // A merge. Folding a category that is one number (Hebrew "two", Arabic "zero") is a style
    // choice; folding a large one (Polish "few" into "many") gives wrong grammar.
    const list = [...cats.entries()].sort((a, b) => b[1].length - a[1].length);
    const small = list.slice(1).every(([, ns]) => ns.length <= 2);
    const what = list.map(([c, ns]) => `"${c}" (${examples(ns, 3)})`).join(" and ");
    out.push({
      severity: small ? "warning" : "error",
      message: `form [${i}] serves ${what}, which ${name} words differently (CLDR has ${categories(locale).length} forms, the header ${nplurals})`,
    });
  }
  for (const [c, idx] of byCat) {
    if (idx.size > 1) out.push({ severity: "warning", message: `"${c}" is split across forms [${[...idx].sort().join("], [")}]; CLDR treats them alike` });
  }
  return out;
}

/** The sampled whole numbers that land on each gettext form index. */
export function gettextIntegers(fn: PluralFn, index: number): number[] {
  const out: number[] = [];
  for (let n = 0; n <= 2000; n++) {
    try {
      if (fn(n) === index) out.push(n);
    } catch {
      return out;
    }
  }
  return out;
}
