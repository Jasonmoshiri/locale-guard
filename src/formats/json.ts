// JSON message files: flat or nested (i18next, react-intl, vue-i18n, Flutter ARB) and Apple String
// Catalogs (.xcstrings). Read with a small parser that keeps line numbers and reports duplicate
// keys, which JSON.parse drops without a word.

import { type Catalog, type Unit, finding, ParseError } from "../types.ts";

export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
export interface JsonObject { [key: string]: JsonValue }

export interface Located {
  value: JsonValue;
  /** Line of every string value and object, by its path of keys. */
  lines: Map<string, number>;
  duplicates: { path: string; line: number }[];
}

export function parseJson(text: string): Located {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let line = 1;
  const lines = new Map<string, number>();
  const duplicates: { path: string; line: number }[] = [];
  const ws = () => {
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === "\n") line++;
      else if (c !== " " && c !== "\t" && c !== "\r") break;
    }
  };
  const fail = (what: string): never => {
    throw new ParseError(`${what} (at ${JSON.stringify(text.slice(i, i + 12))})`, line);
  };
  const str = (): string => {
    let out = "";
    i++;
    for (;;) {
      if (i >= text.length) fail("unterminated string");
      const c = text[i];
      if (c === '"') { i++; return out; }
      if (c === "\n") fail("line break inside a string");
      if (c === "\\") {
        const e = text[i + 1];
        const map: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
        if (e in map) { out += map[e]; i += 2; continue; }
        if (e === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) {
          out += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16));
          i += 6;
          continue;
        }
        fail("bad escape");
      }
      out += c;
      i++;
    }
  };
  const value = (path: string): JsonValue => {
    ws();
    const c = text[i];
    const at = line;
    if (c === "{") {
      i++;
      const obj: JsonObject = {};
      lines.set(path, at);
      ws();
      if (text[i] === "}") { i++; return obj; }
      for (;;) {
        ws();
        if (text[i] !== '"') fail("expected a key in quotes");
        const keyLine = line;
        const key = str();
        ws();
        if (text[i] !== ":") fail("expected ':' after a key");
        i++;
        const child = path ? `${path}.${key}` : key;
        if (Object.prototype.hasOwnProperty.call(obj, key)) duplicates.push({ path: child, line: keyLine });
        obj[key] = value(child);
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "}") { i++; return obj; }
        fail("expected ',' or '}'");
      }
    }
    if (c === "[") {
      i++;
      const arr: JsonValue[] = [];
      ws();
      if (text[i] === "]") { i++; return arr; }
      for (;;) {
        arr.push(value(`${path}.${arr.length}`));
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "]") { i++; return arr; }
        fail("expected ',' or ']'");
      }
    }
    if (c === '"') {
      lines.set(path, at);
      return str();
    }
    const m = /^(-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?|true|false|null)/.exec(text.slice(i, i + 40));
    if (!m) return fail("unexpected character");
    i += m[0].length;
    return m[0] === "true" ? true : m[0] === "false" ? false : m[0] === "null" ? null : Number(m[0]);
  };
  const result = value("");
  ws();
  if (i < text.length) fail("text after the end of the JSON");
  return { value: result, lines, duplicates };
}

const PLURAL_KEYS = new Set(["zero", "one", "two", "few", "many", "other"]);

/** A nested object whose keys are all plural categories, with `other`: plural forms (Rails-style). */
export function isPluralMap(v: JsonValue): v is Record<string, string> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  return keys.length > 0 && keys.includes("other") && keys.every((k) => PLURAL_KEYS.has(k) && typeof v[k] === "string");
}

/** Flatten a nested message object into units, keys joined with dots. */
export function flatten(value: JsonValue, lines: Map<string, number>, skip: (key: string) => boolean = () => false): Unit[] {
  const units: Unit[] = [];
  const walk = (v: JsonValue, path: string) => {
    if (typeof v === "string") units.push({ id: path, text: v, line: lines.get(path) ?? 1 });
    else if (isPluralMap(v)) units.push({ id: path, forms: { ...v }, line: lines.get(path) ?? 1 });
    else if (Array.isArray(v)) v.forEach((x, n) => walk(x, `${path}.${n}`));
    else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) if (!skip(k)) walk(x, path ? `${path}.${k}` : k);
    }
  };
  walk(value, "");
  return units;
}

export function readJson(file: string, text: string, locale: string): Catalog {
  const cat: Catalog = { file, format: "json", locale, units: [], problems: [] };
  let parsed: Located;
  try {
    parsed = parseJson(text);
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    cat.problems.push(finding("syntax", "error", { file, line: e.line, locale, id: "" }, `not valid JSON: ${e.message}`));
    return cat;
  }
  for (const d of parsed.duplicates) {
    cat.problems.push(finding("duplicate-key", "error", { file, line: d.line, locale, id: d.path },
      `"${d.path}" appears twice; only the last one is used`));
  }
  const root = parsed.value;
  if (root && typeof root === "object" && !Array.isArray(root) && typeof root["@@locale"] === "string") {
    cat.format = "arb";
    cat.locale = root["@@locale"] as string;
  }
  // Flutter ARB keeps metadata under "@key" and "@@locale"; neither is a message.
  cat.units = flatten(root, parsed.lines, (k) => k.startsWith("@"));
  return cat;
}

/** An Apple String Catalog holds every locale: one catalog each. */
export function readXcstrings(file: string, text: string): Catalog[] {
  let parsed: Located;
  try {
    parsed = parseJson(text);
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    return [{ file, format: "xcstrings", locale: "", units: [], problems: [
      finding("syntax", "error", { file, line: e.line, locale: "", id: "" }, `not valid JSON: ${e.message}`)] }];
  }
  const root = parsed.value as JsonObject;
  const sourceLocale = typeof root?.sourceLanguage === "string" ? root.sourceLanguage : "en";
  const strings = (root?.strings ?? {}) as JsonObject;
  const byLocale = new Map<string, Catalog>();
  const catalog = (locale: string) => {
    let c = byLocale.get(locale);
    if (!c) byLocale.set(locale, (c = { file, format: "xcstrings", locale, sourceLocale, units: [], problems: [] }));
    return c;
  };
  const read = (loc: JsonObject | undefined, path: string): { text?: string; forms?: Record<string, string>; line: number } | undefined => {
    if (!loc) return undefined;
    const unit = loc.stringUnit as JsonObject | undefined;
    if (unit && typeof unit.value === "string") return { text: unit.value, line: parsed.lines.get(`${path}.stringUnit.value`) ?? 1 };
    const plural = (loc.variations as JsonObject | undefined)?.plural as JsonObject | undefined;
    if (plural) {
      const forms: Record<string, string> = {};
      let line = 0;
      for (const [cat, v] of Object.entries(plural)) {
        const value = ((v as JsonObject)?.stringUnit as JsonObject | undefined)?.value;
        if (typeof value === "string") {
          forms[cat] = value;
          line ||= parsed.lines.get(`${path}.variations.plural.${cat}.stringUnit.value`) ?? 1;
        }
      }
      return { forms, line: line || 1 };
    }
    return undefined;
  };
  for (const [key, entry] of Object.entries(strings)) {
    const e = entry as JsonObject;
    if (e?.shouldTranslate === false) continue;
    const locs = (e?.localizations ?? {}) as JsonObject;
    const src = read(locs[sourceLocale] as JsonObject | undefined, `strings.${key}.localizations.${sourceLocale}`)
      ?? { text: key, line: parsed.lines.get(`strings.${key}`) ?? 1 };
    for (const [locale, loc] of Object.entries(locs)) {
      if (locale === sourceLocale) continue;
      const t = read(loc as JsonObject, `strings.${key}.localizations.${locale}`);
      if (!t) continue;
      catalog(locale).units.push({ id: key, text: t.text, forms: t.forms, source: src.text, sourceForms: src.forms, line: t.line });
    }
  }
  return [...byLocale.values()];
}
