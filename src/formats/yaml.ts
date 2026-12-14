// YAML message files, as Rails and many others write them: nested maps of strings, lists, quoted
// and plain scalars, and block scalars (| and >). Anchors, aliases and tags are reported as
// unsupported rather than guessed at.

import { type Catalog, finding, ParseError } from "../types.ts";
import { flatten, type JsonObject, type JsonValue } from "./json.ts";

interface Src { lines: string[]; i: number }

const isBlank = (s: string) => /^\s*(#.*)?$/.test(s);
const indentOf = (s: string) => /^ */.exec(s)![0].length;

function unquoteDouble(body: string, line: number): string {
  return body.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (_, e: string) => {
    const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\", "/": "/", "0": "\0", " ": " ", e: "\x1b", a: "\x07", b: "\b", N: "\u0085", _: " " };
    if (e in simple) return simple[e];
    if ("xuU".includes(e[0])) return String.fromCodePoint(parseInt(e.slice(1), 16));
    throw new ParseError(`unknown escape \\${e} in a double-quoted string`, line);
  });
}

/** Fold the lines of a multi-line flow scalar: a line break becomes a space, an empty line a newline. */
function fold(parts: string[]): string {
  if (parts.length === 1) return parts[0]; // no line break: spaces at the ends are kept
  let out = "";
  let pendingBreaks = 0;
  parts.forEach((p, n) => {
    const t = n === 0 ? p.replace(/\s+$/, "") : n === parts.length - 1 ? p.replace(/^\s+/, "") : p.trim();
    if (n > 0 && t === "" && n < parts.length - 1) { pendingBreaks++; return; }
    if (n > 0) out += pendingBreaks ? "\n".repeat(pendingBreaks) : " ";
    pendingBreaks = 0;
    out += t;
  });
  return out;
}

function quoted(src: Src, start: string, quote: string, startLine: number): { value: string; rest: string } {
  // Collect text until the closing quote, which may be on a later line.
  const parts: string[] = [];
  let text = start.slice(1);
  for (;;) {
    let k = 0;
    let closed = -1;
    while (k < text.length) {
      if (quote === "'" && text[k] === "'") {
        if (text[k + 1] === "'") { k += 2; continue; }
        closed = k;
        break;
      }
      if (quote === '"' && text[k] === "\\") { k += 2; continue; }
      if (quote === '"' && text[k] === '"') { closed = k; break; }
      k++;
    }
    if (closed >= 0) {
      parts.push(text.slice(0, closed));
      const folded = fold(parts);
      const value = quote === "'" ? folded.replace(/''/g, "'") : unquoteDouble(folded, startLine);
      return { value, rest: text.slice(closed + 1) };
    }
    parts.push(text);
    if (src.i >= src.lines.length) throw new ParseError("unclosed quoted string", startLine);
    text = src.lines[src.i++];
  }
}

function blockScalar(src: Src, header: string, parentIndent: number, line: number): string {
  const m = /^([|>])([+-]?)(\d?)([+-]?)\s*(#.*)?$/.exec(header);
  if (!m) throw new ParseError(`can't read block scalar header "${header}"`, line);
  const literal = m[1] === "|";
  const chomp = m[2] || m[4];
  const raw: string[] = [];
  let contentIndent = m[3] ? parentIndent + Number(m[3]) : -1;
  while (src.i < src.lines.length) {
    const l = src.lines[src.i];
    if (l.trim() === "") { raw.push(""); src.i++; continue; }
    const ind = indentOf(l);
    if (contentIndent < 0) contentIndent = ind;
    if (ind < contentIndent || ind <= parentIndent) break;
    raw.push(l.slice(contentIndent));
    src.i++;
  }
  let trailing = 0;
  while (raw.length && raw[raw.length - 1] === "") { raw.pop(); trailing++; }
  let body: string;
  if (literal) body = raw.join("\n");
  else {
    // Folded: a line break between two lines becomes a space; each empty line becomes one newline;
    // more-indented lines keep their breaks.
    body = "";
    raw.forEach((l, n) => {
      const prev = raw[n - 1];
      if (n === 0) body = l;
      else if (l === "") body += "\n";
      else if (prev === "") body += l;
      else if (/^\s/.test(l) || /^\s/.test(prev)) body += "\n" + l;
      else body += " " + l;
    });
  }
  if (chomp === "-") return body;
  if (chomp === "+") return body + "\n".repeat(trailing + 1);
  return body + "\n";
}

function scalar(src: Src, after: string, indent: number, line: number): JsonValue {
  const v = after.trim();
  if (v.startsWith("&") || v.startsWith("*") || v.startsWith("!")) {
    throw new ParseError("anchors, aliases and tags are not supported; write the text out", line);
  }
  if (v.startsWith('"') || v.startsWith("'")) {
    const { value, rest } = quoted(src, v, v[0], line);
    if (!isBlank(rest)) throw new ParseError(`unexpected text after a quoted string: "${rest.trim()}"`, line);
    return value;
  }
  if (v.startsWith("|") || v.startsWith(">")) return blockScalar(src, v, indent, line);
  if (v.startsWith("[")) {
    let text = v;
    while (!text.includes("]") && src.i < src.lines.length) text += " " + src.lines[src.i++].trim();
    const inner = text.slice(1, text.lastIndexOf("]"));
    return inner.trim() === "" ? [] : splitFlow(inner).map((item) => {
      const t = item.trim();
      if (t.startsWith('"')) return unquoteDouble(t.slice(1, -1), line);
      if (t.startsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
      return t;
    });
  }
  if (v.startsWith("{")) throw new ParseError("flow maps ({...}) are not supported; use nested keys", line);
  // A plain scalar, possibly continued on more-indented lines.
  const parts = [v.replace(/\s+#.*$/, "")];
  while (src.i < src.lines.length) {
    const l = src.lines[src.i];
    if (l.trim() === "") {
      const next = src.lines.slice(src.i).find((x) => x.trim() !== "");
      if (next === undefined || indentOf(next) <= indent) break;
      parts.push("");
      src.i++;
      continue;
    }
    if (indentOf(l) <= indent || /^\s*#/.test(l)) break;
    parts.push(l.trim().replace(/\s+#.*$/, ""));
    src.i++;
  }
  const value = fold(parts);
  return value === "~" || value === "null" ? null : value;
}

function splitFlow(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = "";
  for (const c of s) {
    if (q) { cur += c; if (c === q) q = ""; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === ",") { out.push(cur); cur = ""; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

function node(src: Src, path: string, lines: Map<string, number>, duplicates: { path: string; line: number }[]): JsonValue {
  while (src.i < src.lines.length && isBlank(src.lines[src.i])) src.i++;
  if (src.i >= src.lines.length) return null;
  const first = src.lines[src.i];
  const indent = indentOf(first);
  if (/^\s*-(\s|$)/.test(first)) {
    const list: JsonValue[] = [];
    while (src.i < src.lines.length) {
      while (src.i < src.lines.length && isBlank(src.lines[src.i])) src.i++;
      const l = src.lines[src.i];
      if (l === undefined || indentOf(l) !== indent || !/^\s*-(\s|$)/.test(l)) break;
      const line = src.i + 1;
      src.i++;
      const after = l.slice(indent + 1);
      const child = `${path}.${list.length}`;
      if (after.trim() === "") list.push(node(src, child, lines, duplicates));
      else {
        lines.set(child, line);
        list.push(scalar(src, after, indent, line));
      }
    }
    return list;
  }
  const map: JsonObject = {};
  lines.set(path, src.i + 1);
  while (src.i < src.lines.length) {
    while (src.i < src.lines.length && isBlank(src.lines[src.i])) src.i++;
    const l = src.lines[src.i];
    if (l === undefined) break;
    const ind = indentOf(l);
    if (ind < indent) break;
    const line = src.i + 1;
    if (ind > indent) throw new ParseError("unexpected indentation", line);
    if (/^\s*(---|\.\.\.)\s*$/.test(l)) { src.i++; continue; }
    const m = /^\s*("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"][^:#]*?)\s*:(\s+|$)(.*)$/.exec(l);
    if (!m) throw new ParseError(`expected "key: value", got "${l.trim().slice(0, 30)}"`, line);
    let key = m[1];
    if (key.startsWith('"')) key = unquoteDouble(key.slice(1, -1), line);
    else if (key.startsWith("'")) key = key.slice(1, -1).replace(/''/g, "'");
    src.i++;
    const child = path ? `${path}.${key}` : key;
    if (Object.prototype.hasOwnProperty.call(map, key)) duplicates.push({ path: child, line });
    const rest = m[3];
    if (isBlank(rest)) {
      const next = src.lines.slice(src.i).find((x) => !isBlank(x));
      const nested = next !== undefined && (indentOf(next) > ind || (indentOf(next) === ind && /^\s*-(\s|$)/.test(next)));
      map[key] = nested ? node(src, child, lines, duplicates) : null;
      lines.set(child, line);
    } else {
      lines.set(child, line);
      map[key] = scalar(src, rest, ind, line);
    }
  }
  return map;
}

export function parseYaml(text: string): { value: JsonValue; lines: Map<string, number>; duplicates: { path: string; line: number }[] } {
  const src: Src = { lines: text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n"), i: 0 };
  if (src.lines.some((l) => l.includes("\t") && /^\t/.test(l))) {
    const n = src.lines.findIndex((l) => /^\t/.test(l));
    throw new ParseError("YAML can't be indented with tabs", n + 1);
  }
  const lines = new Map<string, number>();
  const duplicates: { path: string; line: number }[] = [];
  const value = node(src, "", lines, duplicates);
  while (src.i < src.lines.length && isBlank(src.lines[src.i])) src.i++;
  if (src.i < src.lines.length) throw new ParseError("unexpected text", src.i + 1);
  return { value, lines, duplicates };
}

export function readYaml(file: string, text: string, locale: string, looksLikeLocale: (s: string) => string | undefined): Catalog {
  const cat: Catalog = { file, format: "yaml", locale, units: [], problems: [] };
  let parsed: ReturnType<typeof parseYaml>;
  try {
    parsed = parseYaml(text);
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    cat.problems.push(finding("syntax", "error", { file, line: e.line, locale, id: "" }, `can't read the YAML: ${e.message}`));
    return cat;
  }
  for (const d of parsed.duplicates) {
    cat.problems.push(finding("duplicate-key", "error", { file, line: d.line, locale, id: d.path }, `"${d.path}" appears twice; only the last one is used`));
  }
  let root = parsed.value;
  let lines = parsed.lines;
  // Rails files start with the locale as the only top-level key.
  if (root && typeof root === "object" && !Array.isArray(root)) {
    const keys = Object.keys(root);
    const loc = keys.length === 1 ? looksLikeLocale(keys[0]) : undefined;
    if (loc) {
      cat.locale = loc;
      const prefix = keys[0] + ".";
      root = root[keys[0]];
      lines = new Map([...lines].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
    }
  }
  cat.units = flatten(root, lines);
  return cat;
}
