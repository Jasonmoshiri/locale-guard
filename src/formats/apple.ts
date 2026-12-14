// Apple Localizable.strings ("key" = "value";) and .stringsdict plural rules (a plist).

import { type Catalog, finding, ParseError, type Unit } from "../types.ts";
import { elements, parseXml, textOf, type XmlElement } from "../xml.ts";

export function parseStrings(text: string): { key: string; value: string; line: number }[] {
  const out: { key: string; value: string; line: number }[] = [];
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let line = 1;
  const skip = () => {
    for (;;) {
      while (i < text.length && /\s/.test(text[i])) { if (text[i] === "\n") line++; i++; }
      if (text.startsWith("/*", i)) {
        const end = text.indexOf("*/", i + 2);
        if (end < 0) throw new ParseError("unclosed comment", line);
        for (let k = i; k < end; k++) if (text[k] === "\n") line++;
        i = end + 2;
      } else if (text.startsWith("//", i)) {
        while (i < text.length && text[i] !== "\n") i++;
      } else return;
    }
  };
  const token = (what: string): string => {
    skip();
    if (text[i] === '"') {
      const start = line;
      let out = "";
      i++;
      for (;;) {
        if (i >= text.length) throw new ParseError(`unterminated ${what}`, start);
        const c = text[i];
        if (c === '"') { i++; return out; }
        if (c === "\n") line++;
        if (c === "\\") {
          const e = text[i + 1];
          if ((e === "U" || e === "u") && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) {
            out += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16));
            i += 6;
            continue;
          }
          const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\", "'": "'", "0": "\0" };
          if (e in map) { out += map[e]; i += 2; continue; }
          throw new ParseError(`unknown escape \\${e} in ${what}`, line);
        }
        out += c;
        i++;
      }
    }
    const m = /^[A-Za-z0-9_.$:/-]+/.exec(text.slice(i, i + 200));
    if (!m) throw new ParseError(`expected a quoted ${what}`, line);
    i += m[0].length;
    return m[0];
  };
  const expect = (c: string, after: string) => {
    skip();
    if (text[i] !== c) throw new ParseError(`expected "${c}" after ${after}`, line);
    i++;
  };
  for (;;) {
    skip();
    if (i >= text.length) return out;
    const at = line;
    const key = token("key");
    expect("=", `the key "${key}"`);
    const value = token("value");
    expect(";", `the value of "${key}" (a missing semicolon or an unescaped quote)`);
    out.push({ key, value, line: at });
  }
}

export function readStrings(file: string, text: string, locale: string): Catalog {
  const cat: Catalog = { file, format: "strings", locale, units: [], problems: [] };
  let entries: ReturnType<typeof parseStrings>;
  try {
    entries = parseStrings(text);
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    cat.problems.push(finding("syntax", "error", { file, line: e.line, locale, id: "" }, `can't read the .strings file: ${e.message}`));
    return cat;
  }
  const seen = new Map<string, number>();
  for (const e of entries) {
    if (seen.has(e.key)) {
      cat.problems.push(finding("duplicate-key", "error", { file, line: e.line, locale, id: e.key }, `"${e.key}" appears twice (first on line ${seen.get(e.key)})`));
    }
    seen.set(e.key, e.line);
    cat.units.push({ id: e.key, text: e.value, line: e.line });
  }
  return cat;
}

type Plist = string | Plist[] | { [k: string]: Plist; } | number | boolean;

function plistValue(el: XmlElement): Plist {
  switch (el.name) {
    case "string": return textOf(el);
    case "integer": case "real": return Number(textOf(el));
    case "true": return true;
    case "false": return false;
    case "array": return elements(el).map(plistValue);
    case "dict": {
      const out: { [k: string]: Plist } = {};
      const kids = elements(el);
      for (let n = 0; n + 1 < kids.length; n += 2) {
        if (kids[n].name !== "key") throw new ParseError("a plist dict entry without a <key>", kids[n].line);
        out[textOf(kids[n])] = plistValue(kids[n + 1]);
      }
      return out;
    }
    default: return textOf(el);
  }
}

export function readStringsdict(file: string, text: string, locale: string): Catalog {
  const cat: Catalog = { file, format: "stringsdict", locale, units: [], problems: [] };
  let root: XmlElement;
  try {
    root = parseXml(text);
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    cat.problems.push(finding("syntax", "error", { file, line: e.line, locale, id: "" }, `not valid XML: ${e.message}`));
    return cat;
  }
  const top = elements(root, "dict")[0];
  if (!top) return cat;
  const kids = elements(top);
  for (let n = 0; n + 1 < kids.length; n += 2) {
    const key = textOf(kids[n]);
    let value: Plist;
    try {
      value = plistValue(kids[n + 1]);
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
      cat.problems.push(finding("syntax", "error", { file, line: e.line, locale, id: key }, e.message));
      continue;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const format = value.NSStringLocalizedFormatKey;
    const unit: Unit = { id: key, text: typeof format === "string" ? format : undefined, forms: {}, line: kids[n].line };
    for (const [name, rule] of Object.entries(value)) {
      if (!rule || typeof rule !== "object" || Array.isArray(rule) || rule.NSStringFormatSpecTypeKey !== "NSStringPluralRuleType") continue;
      for (const [cat2, v] of Object.entries(rule)) {
        if (typeof v === "string" && !cat2.startsWith("NSString")) unit.forms![`${name}.${cat2}`] = v;
      }
    }
    cat.units.push(unit);
  }
  return cat;
}
