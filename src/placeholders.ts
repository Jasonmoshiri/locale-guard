// Placeholders and markup in a message: printf (%s, %1$@, %(name)s), braces ({name}, {0}),
// i18next ({{name}}, $t(key)), Rails (%{name}, %<name>s), Apple plural variables (%#@files@) and
// tags (<b>, </b>, <x id="1"/>). Comparing them between source and target finds the mistakes that
// crash apps or show "{name}" to users.

import { type IcuNode, parseIcu, summarize } from "./icu.ts";

export interface Token {
  kind: "printf" | "named" | "tag";
  /** What must match: "%1$s" -> "1$s", "%s" -> "s", "{name}" -> "name", "<b>" -> "<b>". */
  key: string;
  raw: string;
  /** printf: the argument number (%2$s -> 2), or undefined when unnumbered. */
  index?: number;
  /** printf (and Python %(name)d): the conversion with its length (s, d, ld, @). */
  conv?: string;
  at: number;
}

export type Syntax = "printf" | "icu" | "braces";

// printf conversions; the space flag is left out so "100% sure" is not read as "% s".
const PRINTF = /%(?:(\d+)\$)?[-+0#']*(?:\d+|\*)?(?:\.(?:\d+|\*))?(hh|h|ll|l|L|q|j|z|t)?([diouxXeEfFgGaAcCsSp@])/y;
const PY_NAMED = /%\(([^)\s]+)\)[-+0#]*\d*(?:\.\d+)?[diouxXeEfFgGcrsa]/y;
const APPLE_VAR = /%(?:\d+\$)?#@([A-Za-z_][\w]*)@/y;
const RAILS = /%\{([^{}\s]+)\}|%<([^<>\s]+)>[-+0#]*\d*(?:\.\d+)?[a-zA-Z]/y;
const DOUBLE = /\{\{-?\s*([^{}]+?)\s*\}\}/y;
const NEST = /\$t\(([^()]+)\)/y;
const BRACE = /\{\s*([A-Za-z_][\w.-]*|\d+)\s*(?:[,:][^{}]*)?\}/y;
const TAG = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;

function tagKey(close: string, name: string, attrs: string, self: string): string {
  // XLIFF inline codes are told apart by id; HTML tags by name (attributes are translatable, e.g. title=).
  const id = /\bid\s*=\s*("([^"]*)"|'([^']*)')/.exec(attrs);
  const idPart = id ? ` id="${id[2] ?? id[3]}"` : "";
  return close ? `</${name}>` : self ? `<${name}${idPart}/>` : `<${name}${idPart}>`;
}

/**
 * Find the placeholders and tags. `syntax` says how braces are read: "icu" leaves them to the
 * ICU parser (see icuTokens), "braces" reads {name} as a placeholder, "printf" ignores braces.
 */
export function tokens(text: string, syntax: Syntax): Token[] {
  const out: Token[] = [];
  let i = 0;
  const tryAt = (re: RegExp): RegExpExecArray | null => {
    re.lastIndex = i;
    return re.exec(text);
  };
  while (i < text.length) {
    const c = text[i];
    let m: RegExpExecArray | null;
    if (c === "%") {
      if (text[i + 1] === "%") { i += 2; continue; }
      if ((m = tryAt(APPLE_VAR))) out.push({ kind: "named", key: `%#@${m[1]}@`, raw: m[0], at: i });
      else if ((m = tryAt(PY_NAMED))) out.push({ kind: "named", key: `%(${m[1]})`, raw: m[0], conv: m[0].at(-1), at: i });
      else if ((m = tryAt(RAILS))) out.push({ kind: "named", key: `%{${m[1] ?? m[2]}}`, raw: m[0], at: i });
      else if ((m = tryAt(PRINTF))) {
        const conv = (m[2] ?? "") + m[3];
        out.push({ kind: "printf", key: m[1] ? `${m[1]}$${conv}` : conv, raw: m[0], index: m[1] ? Number(m[1]) : undefined, conv, at: i });
      }
      if (m) { i += m[0].length; continue; }
    } else if (c === "{" && syntax !== "printf") {
      if ((m = tryAt(DOUBLE))) {
        const name = m[1].split(",")[0].trim();
        out.push({ kind: "named", key: `{{${name}}}`, raw: m[0], at: i });
        i += m[0].length;
        continue;
      }
      if (syntax === "braces" && (m = tryAt(BRACE))) {
        out.push({ kind: "named", key: `{${m[1]}}`, raw: m[0], at: i });
        i += m[0].length;
        continue;
      }
    } else if (c === "$" && (m = tryAt(NEST))) {
      out.push({ kind: "named", key: `$t(${m[1].split(",")[0].trim()})`, raw: m[0], at: i });
      i += m[0].length;
      continue;
    } else if (c === "<" && (m = tryAt(TAG))) {
      out.push({ kind: "tag", key: tagKey(m[1], m[2], m[3], m[4]), raw: m[0], at: i });
      i += m[0].length;
      continue;
    }
    i++;
  }
  return out;
}

/** ICU arguments as tokens (every argument name, nested included, plus tags in the text). */
export function icuTokens(nodes: IcuNode[], text: string): Token[] {
  const s = summarize(nodes);
  return [
    ...s.args.map((name, n) => ({ kind: "named" as const, key: `{${name}}`, raw: `{${name}}`, at: n })),
    ...tokens(text, "printf").filter((t) => t.kind === "tag"),
  ];
}

export function tryIcu(text: string): IcuNode[] | undefined {
  try {
    return parseIcu(text);
  } catch {
    return undefined;
  }
}

/** Remove placeholders and tags, for checks that look at the words. */
export function stripTokens(text: string, toks: Token[]): string {
  let out = "";
  let last = 0;
  for (const t of [...toks].sort((a, b) => a.at - b.at)) {
    if (t.at < last || text.slice(t.at, t.at + t.raw.length) !== t.raw) continue;
    out += text.slice(last, t.at) + " ";
    last = t.at + t.raw.length;
  }
  return out + text.slice(last);
}

/** Is this placeholder the count in a plural message (so a "one" form may leave it out)? */
export function isCount(t: Token, pluralArg?: string): boolean {
  if (t.kind === "named" && t.conv && /[diu]/.test(t.conv)) return true;
  if (t.kind === "printf") return /^[l]*[diu]$|^(hh|h|ll|l|j|z|t|q)?[diu]$/.test(t.conv ?? "");
  const name = t.key.replace(/^\{\{|\}\}$|^\{|\}$|^%\{|^%\(|\)$/g, "");
  return name === pluralArg || /^(count|n|num|number|quantity|qty|total|amount)$/i.test(name);
}
