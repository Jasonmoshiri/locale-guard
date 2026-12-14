// Write the corpus (ICU messages per locale) as each file format, the way the usual tools lay them
// out: ICU JSON, i18next JSON, Rails YAML, gettext PO, XLIFF 1.2 and 2.0, Android strings.xml,
// Apple .strings + .stringsdict, and an Apple String Catalog.

import { type IcuNode, parseIcu } from "../src/icu.ts";
import { parsePluralForms } from "../src/plurals.ts";
import { NUMERIC } from "./corpus.ts";

export const FORMATS = ["icu-json", "i18next", "rails-yaml", "po", "xliff12", "xliff20", "android", "apple", "xcstrings"] as const;
export type Format = (typeof FORMATS)[number];

export type Corpus = Record<string, Record<string, string>>; // locale -> id -> ICU message
export type Files = Map<string, string>;

/** Formats that keep the message as ICU text, so ICU-only mistakes can be planted there. */
export const ICU_FORMATS: Format[] = ["icu-json", "xliff12", "xliff20"];
export const PRINTF_FORMATS: Format[] = ["android", "apple", "xcstrings"];

// ---- turning ICU into plain text with each format's placeholders ----

type Ph = (name: string, numeric: boolean, index: number) => string;

/** A message as a plain string or plural forms, after lifting a top-level plural or select out. */
interface Flat {
  kind: "text" | "plural" | "select";
  variable?: string;
  /** key ("" for a plain text) -> nodes */
  forms: Map<string, IcuNode[]>;
}

function flatten(nodes: IcuNode[]): Flat {
  const at = nodes.findIndex((n) => n.type === "plural" || n.type === "select");
  if (at < 0) return { kind: "text", forms: new Map([["", nodes]]) };
  const n = nodes[at] as Extract<IcuNode, { type: "plural" | "select" }>;
  const before = nodes.slice(0, at);
  const after = nodes.slice(at + 1);
  const forms = new Map<string, IcuNode[]>();
  for (const [k, body] of n.options) forms.set(k, [...before, ...body, ...after]);
  return { kind: n.type, variable: n.name, forms };
}

/** Argument names in order of first appearance (the plural variable counts where it stands). */
export function argOrder(nodes: IcuNode[]): string[] {
  const out: string[] = [];
  const walk = (ns: IcuNode[]) => {
    for (const n of ns) {
      if (n.type === "arg") { if (!out.includes(n.name)) out.push(n.name); }
      else if (n.type === "plural") { if (!out.includes(n.name)) out.push(n.name); for (const b of n.options.values()) walk(b); }
      else if (n.type === "select") for (const b of n.options.values()) walk(b);
    }
  };
  walk(nodes);
  return out;
}

function render(nodes: IcuNode[], variable: string | undefined, ph: Ph, order: string[]): string {
  let out = "";
  for (const n of nodes) {
    if (n.type === "text") out += n.value;
    else if (n.type === "arg") out += ph(n.name, NUMERIC.has(n.name), order.indexOf(n.name) + 1);
    else if (n.type === "pound") out += ph(variable ?? "count", true, order.indexOf(variable ?? "count") + 1);
    else throw new Error("nested plural or select: not used in the corpus");
  }
  return out;
}

const printf = (apple: boolean, numbered: boolean): Ph => (name, numeric, index) =>
  `%${numbered ? `${index}$` : ""}${numeric ? "d" : apple ? "@" : "s"}`;

/** printf placeholders are numbered when a message has more than one argument. */
function printfFor(nodes: IcuNode[], apple: boolean): { ph: Ph; order: string[] } {
  const order = argOrder(nodes);
  return { ph: printf(apple, order.length > 1), order };
}

// ---- escaping ----

const xmlText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Escape text for XML but keep <b>, <link> tags as elements, renamed per format. */
function xmlWithTags(s: string, tag: (name: string, close: boolean) => string): string {
  return s.split(/(<\/?[a-z]+>)/).map((part) => {
    const m = /^<(\/?)([a-z]+)>$/.exec(part);
    return m ? tag(m[2], m[1] === "/") : xmlText(part);
  }).join("");
}

function androidEscape(s: string): string {
  let t = s.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/\n/g, "\\n");
  if (/^[@?]/.test(t)) t = "\\" + t;
  return xmlWithTags(t, (name, close) => (name === "link" ? (close ? "</a>" : '<a href="https://example.com/terms">') : `<${close ? "/" : ""}${name}>`));
}

const quoted = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;

// ---- locales per platform ----

const ANDROID: Record<string, string> = { "pt-BR": "pt-rBR", "zh-CN": "zh-rCN" };
const APPLE: Record<string, string> = { "zh-CN": "zh-Hans" };
export const GETTEXT_PLURALS: Record<string, string> = {
  de: "nplurals=2; plural=(n != 1);",
  es: "nplurals=2; plural=(n != 1);",
  fr: "nplurals=2; plural=(n > 1);",
  "pt-BR": "nplurals=2; plural=(n > 1);",
  fa: "nplurals=2; plural=(n > 1);",
  ru: "nplurals=3; plural=(n%10==1 && n%100!=11 ? 0 : n%10>=2 && n%10<=4 && (n%100<10 || n%100>=20) ? 1 : 2);",
  pl: "nplurals=3; plural=(n==1 ? 0 : n%10>=2 && n%10<=4 && (n%100<10 || n%100>=20) ? 1 : 2);",
  ja: "nplurals=1; plural=0;",
  "zh-CN": "nplurals=1; plural=0;",
  ko: "nplurals=1; plural=0;",
  ar: "nplurals=6; plural=(n==0 ? 0 : n==1 ? 1 : n==2 ? 2 : n%100>=3 && n%100<=10 ? 3 : n%100>=11 ? 4 : 5);",
  he: "nplurals=3; plural=(n==1 ? 0 : n==2 ? 1 : 2);",
};

/** The CLDR category each gettext form index stands for, from the smallest number it serves. */
function gettextCategories(locale: string, header: string): string[] {
  const { nplurals, fn } = parsePluralForms(header);
  const rules = new Intl.PluralRules(locale);
  const cats: string[] = [];
  for (let i = 0; i < nplurals; i++) {
    let n = 0;
    while (n < 1000 && fn(n) !== i) n++;
    cats.push(rules.select(n));
  }
  return cats;
}

// ---- the writers ----

/** A broken message can't be turned into other formats; those formats then get the raw text. */
function safeParse(text: string): IcuNode[] | undefined {
  try {
    return parseIcu(text);
  } catch {
    return undefined;
  }
}

function nest(obj: Record<string, unknown>, path: string[], value: unknown): void {
  let o = obj;
  for (const p of path.slice(0, -1)) o = (o[p] ??= {}) as Record<string, unknown>;
  o[path.at(-1)!] = value;
}

function icuJson(corpus: Corpus): Files {
  const files: Files = new Map();
  for (const [locale, msgs] of Object.entries(corpus)) {
    const obj: Record<string, unknown> = {};
    for (const [id, text] of Object.entries(msgs)) nest(obj, id.split("."), text);
    files.set(`icu-json/locales/${locale}.json`, JSON.stringify(obj, null, 2) + "\n");
  }
  return files;
}

function i18next(corpus: Corpus): Files {
  const files: Files = new Map();
  const ph: Ph = (name) => `{{${name}}}`;
  for (const [locale, msgs] of Object.entries(corpus)) {
    const obj: Record<string, unknown> = {};
    for (const [id, text] of Object.entries(msgs)) {
      const nodes = safeParse(text);
      const path = id.split(".");
      if (!nodes) { nest(obj, path, text); continue; }
      const flat = flatten(nodes);
      const order = argOrder(nodes);
      // i18next counts with {{count}}, so the plural variable is renamed to count.
      const phCount: Ph = (name, numeric, i) => (name === flat.variable ? "{{count}}" : ph(name, numeric, i));
      for (const [k, body] of flat.forms) {
        const value = render(body, flat.variable, phCount, order);
        if (flat.kind === "text") nest(obj, path, value);
        else if (flat.kind === "select") nest(obj, [...path.slice(0, -1), k === "other" ? path.at(-1)! : `${path.at(-1)}_${k}`], value);
        else nest(obj, [...path.slice(0, -1), `${path.at(-1)}_${k === "=0" ? "zero" : k}`], value);
      }
    }
    files.set(`i18next/locales/${locale}/translation.json`, JSON.stringify(obj, null, 2) + "\n");
  }
  return files;
}

function railsYaml(corpus: Corpus): Files {
  const files: Files = new Map();
  const ph: Ph = (name) => `%{${name}}`;
  for (const [locale, msgs] of Object.entries(corpus)) {
    const obj: Record<string, unknown> = {};
    for (const [id, text] of Object.entries(msgs)) {
      const nodes = safeParse(text);
      const path = id.split(".");
      if (!nodes) { nest(obj, path, text); continue; }
      const flat = flatten(nodes);
      const order = argOrder(nodes);
      // Rails pluralizes on :count.
      const phCount: Ph = (name, numeric, i) => (name === flat.variable ? "%{count}" : ph(name, numeric, i));
      if (flat.kind === "text") nest(obj, path, render(flat.forms.get("")!, undefined, ph, order));
      else for (const [k, body] of flat.forms) nest(obj, [...path, k === "=0" ? "zero" : k], render(body, flat.variable, phCount, order));
    }
    const lines: string[] = [`${locale}:`];
    const emit = (o: Record<string, unknown>, depth: number) => {
      for (const [k, v] of Object.entries(o)) {
        const pad = "  ".repeat(depth);
        if (typeof v === "string") lines.push(`${pad}${k}: ${quoted(v)}`);
        else { lines.push(`${pad}${k}:`); emit(v as Record<string, unknown>, depth + 1); }
      }
    };
    emit(obj, 1);
    files.set(`rails/config/locales/${locale}.yml`, lines.join("\n") + "\n");
  }
  return files;
}

function po(corpus: Corpus): Files {
  const files: Files = new Map();
  const ph: Ph = (name, numeric) => `%(${name})${numeric ? "d" : "s"}`;
  const en = corpus.en;
  for (const [locale, msgs] of Object.entries(corpus)) {
    if (locale === "en") continue;
    const header = GETTEXT_PLURALS[locale];
    const cats = gettextCategories(locale, header);
    const out = [
      'msgid ""', 'msgstr ""',
      `"Language: ${locale.replace("-", "_")}\\n"`,
      '"MIME-Version: 1.0\\n"',
      '"Content-Type: text/plain; charset=UTF-8\\n"',
      '"Content-Transfer-Encoding: 8bit\\n"',
      `"Plural-Forms: ${header}\\n"`,
      "",
    ];
    for (const [id, text] of Object.entries(msgs)) {
      const srcNodes = safeParse(en[id]);
      const nodes = safeParse(text);
      if (!srcNodes) continue;
      const sflat = flatten(srcNodes);
      const order = argOrder(srcNodes);
      if (!nodes) {
        out.push(`msgctxt ${quoted(id)}`, `msgid ${quoted(en[id])}`, `msgstr ${quoted(text)}`, "");
        continue;
      }
      const flat = flatten(nodes);
      if (sflat.kind === "text") {
        out.push("#, python-format", `msgctxt ${quoted(id)}`, `msgid ${quoted(render(sflat.forms.get("")!, undefined, ph, order))}`,
          `msgstr ${quoted(render(flat.forms.get("")!, undefined, ph, order))}`, "");
      } else if (sflat.kind === "select") {
        for (const [k, body] of sflat.forms) {
          const t = flat.forms.get(k) ?? flat.forms.get("other")!;
          out.push("#, python-format", `msgctxt ${quoted(`${id}.${k}`)}`, `msgid ${quoted(render(body, undefined, ph, order))}`,
            `msgstr ${quoted(render(t, undefined, ph, order))}`, "");
        }
      } else {
        out.push("#, python-format", `msgctxt ${quoted(id)}`,
          `msgid ${quoted(render(sflat.forms.get("one")!, sflat.variable, ph, order))}`,
          `msgid_plural ${quoted(render(sflat.forms.get("other")!, sflat.variable, ph, order))}`);
        cats.forEach((c, i) => {
          const body = flat.forms.get(c);
          if (body) out.push(`msgstr[${i}] ${quoted(render(body, flat.variable, ph, order))}`);
        });
        out.push("");
      }
    }
    files.set(`gettext/po/${locale}.po`, out.join("\n"));
  }
  return files;
}

function xliff(corpus: Corpus, version: 1 | 2): Files {
  const files: Files = new Map();
  const tag = version === 1
    ? (name: string, close: boolean) => (close ? "</g>" : `<g id="${name}">`)
    : (name: string, close: boolean) => (close ? "</pc>" : `<pc id="${name}">`);
  for (const [locale, msgs] of Object.entries(corpus)) {
    if (locale === "en") continue;
    const units: string[] = [];
    for (const [id, text] of Object.entries(msgs)) {
      const src = xmlWithTags(corpus.en[id], tag);
      const tgt = xmlWithTags(text, tag);
      if (version === 1) {
        const width = id === "nav.signOut" ? ' maxwidth="20" size-unit="char"' : "";
        units.push(`      <trans-unit id="${id}" resname="${id}"${width}>`, `        <source>${src}</source>`,
          `        <target state="translated">${tgt}</target>`, "      </trans-unit>");
      } else {
        units.push(`    <unit id="${id}">`, '      <segment state="translated">', `        <source>${src}</source>`,
          `        <target>${tgt}</target>`, "      </segment>", "    </unit>");
      }
    }
    const body = version === 1
      ? ['<?xml version="1.0" encoding="UTF-8"?>', '<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">',
        `  <file source-language="en" target-language="${locale}" datatype="plaintext" original="messages">`, "    <body>",
        ...units, "    </body>", "  </file>", "</xliff>"]
      : ['<?xml version="1.0" encoding="UTF-8"?>', `<xliff xmlns="urn:oasis:names:tc:xliff:document:2.0" version="2.0" srcLang="en" trgLang="${locale}">`,
        '  <file id="messages">', ...units, "  </file>", "</xliff>"];
    files.set(`xliff${version === 1 ? "12" : "20"}/${locale}.xlf`, body.join("\n") + "\n");
  }
  return files;
}

function android(corpus: Corpus): Files {
  const files: Files = new Map();
  for (const [locale, msgs] of Object.entries(corpus)) {
    const out = ['<?xml version="1.0" encoding="utf-8"?>', "<resources>"];
    for (const [id, text] of Object.entries(msgs)) {
      const name = id.replace(/\./g, "_");
      const nodes = safeParse(text);
      if (!nodes) { out.push(`    <string name="${name}">${androidEscape(text)}</string>`); continue; }
      const { ph, order } = printfFor(safeParse(corpus.en[id]) ?? nodes, false);
      const flat = flatten(nodes);
      if (flat.kind === "text") out.push(`    <string name="${name}">${androidEscape(render(flat.forms.get("")!, undefined, ph, order))}</string>`);
      else if (flat.kind === "select") {
        for (const [k, body] of flat.forms) out.push(`    <string name="${k === "other" ? name : `${name}_${k}`}">${androidEscape(render(body, undefined, ph, order))}</string>`);
      } else {
        out.push(`    <plurals name="${name}">`);
        for (const [k, body] of flat.forms) {
          if (k.startsWith("=")) continue; // Android has no exact matches
          out.push(`        <item quantity="${k}">${androidEscape(render(body, flat.variable, ph, order))}</item>`);
        }
        out.push("    </plurals>");
      }
    }
    out.push("</resources>");
    const folder = locale === "en" ? "values" : `values-${ANDROID[locale] ?? locale}`;
    files.set(`android/res/${folder}/strings.xml`, out.join("\n") + "\n");
  }
  return files;
}

function apple(corpus: Corpus): Files {
  const files: Files = new Map();
  for (const [locale, msgs] of Object.entries(corpus)) {
    const strings: string[] = [];
    const dict: string[] = [];
    for (const [id, text] of Object.entries(msgs)) {
      const nodes = safeParse(text);
      if (!nodes) { strings.push(`${quoted(id)} = ${quoted(text)};`); continue; }
      const { ph, order } = printfFor(safeParse(corpus.en[id]) ?? nodes, true);
      const flat = flatten(nodes);
      if (flat.kind === "text") strings.push(`${quoted(id)} = ${quoted(render(flat.forms.get("")!, undefined, ph, order))};`);
      else if (flat.kind === "select") {
        for (const [k, body] of flat.forms) strings.push(`${quoted(`${id}.${k}`)} = ${quoted(render(body, undefined, ph, order))};`);
      } else {
        const v = flat.variable!;
        dict.push(`  <key>${id}</key>`, "  <dict>", "    <key>NSStringLocalizedFormatKey</key>", `    <string>%#@${v}@</string>`,
          `    <key>${v}</key>`, "    <dict>", "      <key>NSStringFormatSpecTypeKey</key>", "      <string>NSStringPluralRuleType</string>",
          "      <key>NSStringFormatValueTypeKey</key>", "      <string>d</string>");
        for (const [k, body] of flat.forms) {
          dict.push(`      <key>${k === "=0" ? "zero" : k}</key>`, `      <string>${xmlText(render(body, v, ph, order))}</string>`);
        }
        dict.push("    </dict>", "  </dict>");
      }
    }
    const dir = `apple/${APPLE[locale] ?? locale}.lproj`;
    files.set(`${dir}/Localizable.strings`, strings.join("\n") + "\n");
    files.set(`${dir}/Localizable.stringsdict`, ['<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">', "<dict>", ...dict, "</dict>", "</plist>"].join("\n") + "\n");
  }
  return files;
}

function xcstrings(corpus: Corpus): Files {
  const strings: Record<string, { localizations: Record<string, unknown> }> = {};
  for (const [locale, msgs] of Object.entries(corpus)) {
    const loc = APPLE[locale] ?? locale;
    for (const [id, text] of Object.entries(msgs)) {
      const nodes = safeParse(text);
      const unit = (value: string) => ({ stringUnit: { state: "translated", value } });
      if (!nodes) {
        (strings[id] ??= { localizations: {} }).localizations[loc] = unit(text);
        continue;
      }
      const { ph, order } = printfFor(safeParse(corpus.en[id]) ?? nodes, true);
      const flat = flatten(nodes);
      if (flat.kind === "text") (strings[id] ??= { localizations: {} }).localizations[loc] = unit(render(flat.forms.get("")!, undefined, ph, order));
      else if (flat.kind === "select") {
        for (const [k, body] of flat.forms) (strings[`${id}.${k}`] ??= { localizations: {} }).localizations[loc] = unit(render(body, undefined, ph, order));
      } else {
        const plural: Record<string, unknown> = {};
        for (const [k, body] of flat.forms) plural[k === "=0" ? "zero" : k] = unit(render(body, flat.variable, ph, order));
        (strings[id] ??= { localizations: {} }).localizations[loc] = { variations: { plural } };
      }
    }
  }
  return new Map([["xcstrings/Localizable.xcstrings", JSON.stringify({ sourceLanguage: "en", strings, version: "1.0" }, null, 2) + "\n"]]);
}

export function write(format: Format, corpus: Corpus): Files {
  switch (format) {
    case "icu-json": return icuJson(corpus);
    case "i18next": return i18next(corpus);
    case "rails-yaml": return railsYaml(corpus);
    case "po": return po(corpus);
    case "xliff12": return xliff(corpus, 1);
    case "xliff20": return xliff(corpus, 2);
    case "android": return android(corpus);
    case "apple": return apple(corpus);
    case "xcstrings": return xcstrings(corpus);
  }
}

/** The platform's name for a locale in file paths (Android's pt-rBR, Apple's zh-Hans). */
export function platformLocale(format: Format, locale: string): string {
  if (format === "apple" || format === "xcstrings") return APPLE[locale] ?? locale;
  return locale;
}

