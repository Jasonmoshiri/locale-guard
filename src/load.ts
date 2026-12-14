// Find translation files, tell their locale from the path (or the file itself), read them and
// group them into families: one source file and its translations.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative, sep } from "node:path";
import { readAndroid, androidLocale } from "./formats/android.ts";
import { readStrings, readStringsdict } from "./formats/apple.ts";
import { readJson, readXcstrings } from "./formats/json.ts";
import { readPo } from "./formats/po.ts";
import { readXliff } from "./formats/xliff.ts";
import { readYaml } from "./formats/yaml.ts";
import type { Family } from "./checks.ts";
import { type Catalog, finding } from "./types.ts";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", "coverage", "vendor", "Pods", ".gradle", ".next", ".venv", "target", "DerivedData"]);
const EXTENSIONS = new Set([".json", ".arb", ".yml", ".yaml", ".po", ".xlf", ".xliff", ".xml", ".strings", ".stringsdict", ".xcstrings"]);
const THREE_LETTER = new Set(["fil", "haw", "yue", "ckb", "gsw", "ast", "kab", "nds", "sah", "tzm", "zgh", "chr", "ceb", "kok", "mai", "mni", "sat"]);

let names: Intl.DisplayNames | undefined;

/** Is this a locale code like fa, pt-BR, pt_BR, zh-Hans, sr-Latn-RS? Returns it in BCP 47 form. */
export function asLocale(s: string): string | undefined {
  const m = /^([a-z]{2,3})(?:[-_]([A-Za-z]{4}))?(?:[-_]([A-Za-z]{2}|\d{3}))?$/.exec(s);
  if (!m) return undefined;
  const [, lang, script, region] = m;
  if (lang.length === 3 && !THREE_LETTER.has(lang)) return undefined;
  names ??= new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
  if (!names.of(lang)) return undefined;
  const code = [lang, script && script[0].toUpperCase() + script.slice(1).toLowerCase(), region?.toUpperCase()].filter(Boolean).join("-");
  try {
    return Intl.getCanonicalLocales(code)[0];
  } catch {
    return undefined;
  }
}

export interface Located {
  locale: string | undefined;
  /** The path with the locale replaced by {locale}: files that differ only there are one family. */
  family: string;
  /** Android's plain values/ folder and Apple's Base.lproj hold the source language. */
  isDefault?: boolean;
}

/** Tell the locale from a path: values-fa/, fa.lproj/, locales/fa/x.json, fa.json, messages.fa.po. */
export function locate(path: string): Located {
  const parts = path.split(/[\\/]/);
  const file = parts.at(-1)!;
  const dirs = parts.slice(0, -1);
  const ext = extname(file);
  const join2 = (ps: string[]) => ps.join("/");

  const parent = dirs.at(-1) ?? "";
  if (ext === ".xml" && /^values(-|$)/.test(parent)) {
    const loc = androidLocale(parent);
    if (loc !== undefined) {
      return { locale: loc === "" ? undefined : asLocale(loc.replace(/-r?([A-Z]{2})$/, "-$1")) ?? loc,
        family: join2([...dirs.slice(0, -1), "values{-locale}", file]), isDefault: loc === "" };
    }
  }
  for (let i = dirs.length - 1; i >= 0; i--) {
    const lproj = /^(.+)\.lproj$/.exec(dirs[i]);
    if (lproj) {
      const fam = join2([...dirs.slice(0, i), "{locale}.lproj", ...dirs.slice(i + 1), file]);
      if (lproj[1] === "Base") return { locale: undefined, family: fam, isDefault: true };
      return { locale: asLocale(lproj[1]), family: fam };
    }
  }
  // The file name: fa.json, pt-BR.yml, messages.fa.json, fa.messages.po.
  const stem = file.slice(0, file.length - ext.length);
  const pieces = stem.split(".");
  for (let i = pieces.length - 1; i >= 0; i--) {
    const loc = asLocale(pieces[i]);
    if (loc) {
      const named = [...pieces.slice(0, i), "{locale}", ...pieces.slice(i + 1)].join(".") + ext;
      return { locale: loc, family: join2([...dirs, named]) };
    }
  }
  // ARB: app_fa.arb, intl_pt_BR.arb.
  const arb = /^(.*?)[_-]([a-z]{2,3}(?:[_-][A-Za-z]{4})?(?:[_-][A-Z]{2})?)$/.exec(stem);
  if (arb && (ext === ".arb" || ext === ".json")) {
    const loc = asLocale(arb[2]);
    if (loc) return { locale: loc, family: join2([...dirs, `${arb[1]}_{locale}${ext}`]) };
  }
  // A folder: locales/fa/common.json, fa/LC_MESSAGES/app.po.
  for (let i = dirs.length - 1; i >= 0; i--) {
    if (dirs[i] === "LC_MESSAGES") continue;
    const loc = asLocale(dirs[i]);
    if (loc) return { locale: loc, family: join2([...dirs.slice(0, i), "{locale}", ...dirs.slice(i + 1), file]) };
  }
  return { locale: undefined, family: path.replaceAll("\\", "/") };
}

/** Does this path look like a translation file worth reading when scanning a folder? */
export function isCandidate(path: string): boolean {
  const ext = extname(path);
  if (!EXTENSIONS.has(ext)) return false;
  if (ext === ".xml") return /(^|[\\/])values(-[^\\/]+)?[\\/][^\\/]+\.xml$/.test(path) && /strings|plurals|arrays/i.test(basename(path));
  if ([".po", ".xlf", ".xliff", ".strings", ".stringsdict", ".xcstrings", ".arb"].includes(ext)) return true;
  const l = locate(path);
  return l.locale !== undefined;
}

/** Scan a folder. Only the part of the path below `root` decides, so a parent folder named like a locale doesn't count. */
export function walk(root: string, out: string[] = [], base = root): string[] {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = join(root, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out, base);
    } else if (entry.isFile() && isCandidate(relative(base, full).split(sep).join("/"))) out.push(full);
  }
  return out;
}

/** Expand arguments: folders are scanned, files taken as given. */
export function collect(args: string[], cwd: string): string[] {
  const files: string[] = [];
  for (const a of args.length ? args : ["."]) {
    const full = join(cwd, a);
    const st = statSync(full, { throwIfNoEntry: false });
    if (!st) throw new Error(`no such file or folder: ${a}`);
    if (st.isDirectory()) walk(full, files);
    else files.push(full);
  }
  return [...new Set(files)].map((f) => relative(cwd, f).split(sep).join("/")).sort();
}

/** Decode a file: UTF-8, or UTF-16 with a byte-order mark (older .strings files). */
export function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  const text = new TextDecoder("utf-8").decode(bytes);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Read one file into catalogs (String Catalogs and XLIFF can hold several locales). */
export function readCatalogs(path: string, text: string, sourceLocale: string): { catalogs: Catalog[]; located: Located } {
  const located = locate(path);
  const locale = located.locale ?? (located.isDefault ? sourceLocale : "");
  const ext = extname(path);
  let catalogs: Catalog[];
  switch (ext) {
    case ".json":
    case ".arb":
      catalogs = [readJson(path, text, locale)];
      break;
    case ".xcstrings":
      catalogs = readXcstrings(path, text);
      break;
    case ".yml":
    case ".yaml":
      catalogs = [readYaml(path, text, locale, asLocale)];
      break;
    case ".po":
      catalogs = [readPo(path, text, locale)];
      break;
    case ".xlf":
    case ".xliff":
      catalogs = readXliff(path, text, locale);
      break;
    case ".xml":
      catalogs = [readAndroid(path, text, locale)];
      break;
    case ".strings":
      catalogs = [readStrings(path, text, locale)];
      break;
    case ".stringsdict":
      catalogs = [readStringsdict(path, text, locale)];
      break;
    default:
      catalogs = [];
  }
  for (const c of catalogs) {
    if (!c.locale && ext !== ".xcstrings") {
      c.problems.push(finding("locale", "warning", { file: path, line: 1, locale: "", id: "" },
        "can't tell which language this file is; name it or its folder after the locale (fa.json, locales/fa/, values-fa/)"));
    }
  }
  return { catalogs, located };
}

function sameLanguage(a: string, b: string): boolean {
  return a.toLowerCase().split("-")[0] === b.toLowerCase().split("-")[0];
}

/**
 * Group catalogs into families. Files whose units carry their own source text (gettext, XLIFF,
 * String Catalogs) stand alone; the others pair with the source-language file of their family.
 */
export function families(read: { catalogs: Catalog[]; located: Located }[], sourceLocale: string): Family[] {
  const out: Family[] = [];
  const groups = new Map<string, { catalog: Catalog; located: Located }[]>();
  for (const r of read) {
    for (const c of r.catalogs) {
      if (["po", "xliff", "xliff2", "xcstrings"].includes(c.format)) {
        out.push({ key: c.file + "#" + c.locale, targets: [c] });
        continue;
      }
      const key = r.located.family;
      const g = groups.get(key) ?? [];
      g.push({ catalog: c, located: r.located });
      groups.set(key, g);
    }
  }
  for (const [key, members] of groups) {
    const exact = members.find((m) => m.located.isDefault) ?? members.find((m) => m.catalog.locale === sourceLocale)
      ?? members.find((m) => m.catalog.locale && sameLanguage(m.catalog.locale, sourceLocale));
    const source = exact?.catalog;
    out.push({ key, source, targets: members.map((m) => m.catalog).filter((c) => c !== source) });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

/** Read the files and group them. `readText` lets a caller read from git instead of the disk. */
export function load(paths: string[], sourceLocale: string, readText: (p: string) => Uint8Array | undefined = (p) => readFileSync(p)): Family[] {
  const read: { catalogs: Catalog[]; located: Located }[] = [];
  for (const p of paths) {
    const bytes = readText(p);
    if (bytes === undefined) continue;
    read.push(readCatalogs(p, decode(bytes), sourceLocale));
  }
  return families(read, sourceLocale);
}
