// Android resources (values-*/strings.xml): <string>, <plurals> and <string-array>, unescaped the way
// the resource compiler does it, with the escaping mistakes that break a build reported.

import { type Catalog, finding, ParseError, type Severity } from "../types.ts";
import { elements, innerMarkup, parseXml, type XmlElement } from "../xml.ts";

/** Unescape like aapt2: quotes keep whitespace, \' \" \n \t \\ \@ \? \uXXXX, unquoted whitespace collapses. */
export function unescapeAndroid(raw: string): { text: string; problems: { severity: Severity; message: string }[] } {
  const problems: { severity: Severity; message: string }[] = [];
  const out: { c: string; kept: boolean }[] = []; // kept: escaped or quoted, never trimmed
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === "\\") {
      const e = raw[i + 1];
      if (e === "u" && /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 2, i + 6))) {
        out.push({ c: String.fromCharCode(parseInt(raw.slice(i + 2, i + 6), 16)), kept: true });
        i += 5;
        continue;
      }
      const map: Record<string, string> = { n: "\n", t: "\t", "'": "'", '"': '"', "\\": "\\", "@": "@", "?": "?" };
      if (e !== undefined && e in map) { out.push({ c: map[e], kept: true }); i++; continue; }
      problems.push({ severity: "warning", message: `unknown escape "\\${e ?? ""}"` });
      continue;
    }
    if (c === '"') { quoted = !quoted; continue; }
    if (c === "'" && !quoted) problems.push({ severity: "error", message: "apostrophe without a backslash (write \\'); the build fails" });
    if (!quoted && /\s/.test(c)) {
      const last = out[out.length - 1];
      if (!last || last.kept || last.c !== " ") out.push({ c: " ", kept: false });
      continue;
    }
    out.push({ c, kept: quoted });
  }
  if (quoted) problems.push({ severity: "warning", message: "a double quote is never closed, so the spacing after it is kept as typed" });
  while (out.length && !out[0].kept && out[0].c === " ") out.shift();
  while (out.length && !out[out.length - 1].kept && out[out.length - 1].c === " ") out.pop();
  return { text: out.map((x) => x.c).join(""), problems };
}

function startsAsReference(raw: string): boolean {
  return /^\s*[@?]/.test(raw);
}

export function readAndroid(file: string, text: string, locale: string): Catalog {
  const cat: Catalog = { file, format: "android", locale, units: [], problems: [] };
  let root: XmlElement;
  try {
    root = parseXml(text);
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    cat.problems.push(finding("syntax", "error", { file, line: e.line, locale, id: "" }, `not valid XML: ${e.message}`));
    return cat;
  }
  const seen = new Map<string, number>();
  const read = (el: XmlElement, id: string): { text: string; raw: string } => {
    const raw = innerMarkup(el);
    const { text: value, problems } = unescapeAndroid(raw);
    for (const p of problems) cat.problems.push(finding("android-escape", p.severity, { file, line: el.line, locale, id }, p.message));
    if (startsAsReference(raw) && el.attrs.formatted !== "false") {
      cat.problems.push(finding("android-escape", "error", { file, line: el.line, locale, id },
        `starts with "${raw.trim()[0]}", so Android reads it as a resource reference; write \\${raw.trim()[0]}`));
    }
    return { text: value, raw };
  };
  for (const el of elements(root)) {
    const name = el.attrs.name;
    if (!name || el.attrs.translatable === "false") continue;
    if (seen.has(name)) {
      cat.problems.push(finding("duplicate-key", "error", { file, line: el.line, locale, id: name }, `"${name}" is defined twice (first on line ${seen.get(name)})`));
    }
    seen.set(name, el.line);
    const flags = el.attrs.formatted === "false" ? ["no-format"] : undefined;
    if (el.name === "string") {
      const { text: value, raw } = read(el, name);
      cat.units.push({ id: name, text: value, raw, line: el.line, flags });
    } else if (el.name === "plurals") {
      const forms: Record<string, string> = {};
      for (const item of elements(el, "item")) {
        const q = item.attrs.quantity;
        if (q) forms[q] = read(item, `${name}:${q}`).text;
      }
      cat.units.push({ id: name, forms, line: el.line, flags });
    } else if (el.name === "string-array") {
      elements(el, "item").forEach((item, n) => {
        const { text: value, raw } = read(item, `${name}.${n}`);
        cat.units.push({ id: `${name}.${n}`, text: value, raw, line: item.line, flags });
      });
    }
  }
  return cat;
}

/** Android resource folders name locales like values-pt-rBR or values-b+sr+Latn. */
export function androidLocale(folder: string): string | undefined {
  if (folder === "values") return "";
  const bcp = /^values-b\+([a-zA-Z0-9+]+)/.exec(folder);
  if (bcp) return bcp[1].split("+").join("-");
  const m = /^values-([a-z]{2,3})(?:-r([A-Z]{2}))?(?:-|$)/.exec(folder);
  return m ? (m[2] ? `${m[1]}-${m[2]}` : m[1]) : undefined;
}
