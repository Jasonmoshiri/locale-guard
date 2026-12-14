// gettext PO files: msgctxt, msgid, msgid_plural, msgstr and msgstr[n], flags (#, fuzzy, c-format)
// and the header's Language and Plural-Forms. The msgid is the source text.

import { type Catalog, finding, ParseError, type Unit } from "../types.ts";

interface Entry {
  ctxt?: string;
  id?: string;
  idPlural?: string;
  str?: string;
  strs: string[];
  flags: string[];
  line: number;
  obsolete: boolean;
}

function unescapePo(s: string, line: number): string {
  return s.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g, (_, e: string) => {
    const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\", a: "\x07", b: "\b", f: "\f", v: "\v" };
    if (e in simple) return simple[e];
    if (e[0] === "x") return String.fromCharCode(parseInt(e.slice(1), 16));
    if (/^[0-7]+$/.test(e)) return String.fromCharCode(parseInt(e, 8));
    throw new ParseError(`unknown escape \\${e}`, line);
  });
}

export function parsePo(text: string): Entry[] {
  const lines = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
  const entries: Entry[] = [];
  let cur: Entry = { strs: [], flags: [], line: 0, obsolete: false };
  let field: { name: string; index?: number } | null = null;
  const flush = () => {
    if (cur.id !== undefined) entries.push(cur);
    cur = { strs: [], flags: [], line: 0, obsolete: false };
    field = null;
  };
  const append = (value: string) => {
    if (!field) return;
    const f = field;
    if (f.name === "msgctxt") cur.ctxt = (cur.ctxt ?? "") + value;
    else if (f.name === "msgid") cur.id = (cur.id ?? "") + value;
    else if (f.name === "msgid_plural") cur.idPlural = (cur.idPlural ?? "") + value;
    else if (f.name === "msgstr" && f.index === undefined) cur.str = (cur.str ?? "") + value;
    else if (f.name === "msgstr") cur.strs[f.index!] = (cur.strs[f.index!] ?? "") + value;
  };
  lines.forEach((raw, n) => {
    const line = n + 1;
    let l = raw.trim();
    if (l === "") { if (cur.id !== undefined && cur.str !== undefined || cur.strs.length) flush(); return; }
    if (l.startsWith("#~")) { cur.obsolete = true; l = l.slice(2).trim(); if (!l || l.startsWith("#")) return; }
    else if (l.startsWith("#")) {
      if (field && (cur.str !== undefined || cur.strs.length)) flush();
      if (l.startsWith("#,")) cur.flags.push(...l.slice(2).split(",").map((s) => s.trim()).filter(Boolean));
      return;
    }
    const kw = /^(msgctxt|msgid_plural|msgid|msgstr)(\[(\d+)\])?\s+(".*")$/.exec(l);
    if (kw) {
      const name = kw[1];
      if ((name === "msgid" || name === "msgctxt") && (cur.str !== undefined || cur.strs.length)) flush();
      if (name === "msgctxt" || (name === "msgid" && cur.ctxt === undefined)) cur.line = line;
      if (name === "msgid" && !cur.line) cur.line = line;
      field = { name, index: kw[3] !== undefined ? Number(kw[3]) : undefined };
      if (name === "msgid") cur.id = "";
      append(quotedBody(kw[4], line));
      return;
    }
    if (l.startsWith('"')) {
      if (!field) throw new ParseError("a quoted line outside any msgid or msgstr", line);
      append(quotedBody(l, line));
      return;
    }
    throw new ParseError(`can't read "${l.slice(0, 30)}"`, line);
  });
  flush();
  return entries;
}

function quotedBody(s: string, line: number): string {
  if (!/^"(?:[^"\\]|\\.)*"$/.test(s)) throw new ParseError(`badly quoted string ${s.slice(0, 30)}`, line);
  return unescapePo(s.slice(1, -1), line);
}

export function headerField(header: string, name: string): string | undefined {
  const m = new RegExp(`^${name}:\\s*(.*)$`, "im").exec(header);
  return m ? m[1].trim() : undefined;
}

export function readPo(file: string, text: string, locale: string): Catalog {
  const cat: Catalog = { file, format: "po", locale, units: [], problems: [] };
  let entries: Entry[];
  try {
    entries = parsePo(text);
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    cat.problems.push(finding("syntax", "error", { file, line: e.line, locale, id: "" }, `can't read the PO file: ${e.message}`));
    return cat;
  }
  const seen = new Map<string, number>();
  for (const e of entries) {
    if (e.obsolete) continue;
    if (e.id === "" && e.ctxt === undefined) {
      const header = e.str ?? "";
      const lang = headerField(header, "Language");
      if (lang) cat.locale = lang.replace(/_/g, "-");
      const pf = headerField(header, "Plural-Forms");
      if (pf) {
        const m = /nplurals\s*=\s*(\d+)\s*;\s*plural\s*=\s*([^;]+);?/.exec(pf);
        if (m) cat.pluralForms = { nplurals: Number(m[1]), expr: m[2].trim(), line: e.line };
        else cat.problems.push(finding("plural-forms", "error", { file, line: e.line, locale: cat.locale, id: "" }, `can't read Plural-Forms "${pf}"`));
      }
      continue;
    }
    const id = (e.ctxt !== undefined ? e.ctxt + "\u0004" : "") + e.id;
    if (seen.has(id)) {
      cat.problems.push(finding("duplicate-key", "error", { file, line: e.line, locale: cat.locale, id: label(e) },
        `"${label(e)}" appears twice (first on line ${seen.get(id)}); msgfmt refuses duplicates`));
    }
    seen.set(id, e.line);
    const unit: Unit = { id, line: e.line, flags: e.flags, source: e.id };
    if (e.idPlural !== undefined) {
      unit.sourceForms = { one: e.id!, other: e.idPlural };
      // msgstr[n] can skip an index; forEach leaves the gap out, and the count check reports it.
      unit.forms = {};
      e.strs.forEach((s, n) => { unit.forms![String(n)] = s ?? ""; });
    } else unit.text = e.str ?? "";
    cat.units.push(unit);
  }
  return cat;
}

/** A readable name for an entry: its context and msgid. */
export function label(e: { ctxt?: string; id?: string }): string {
  const id = (e.id ?? "").length > 50 ? e.id!.slice(0, 47) + "..." : e.id ?? "";
  return e.ctxt !== undefined ? `${e.ctxt} | ${id}` : id;
}
