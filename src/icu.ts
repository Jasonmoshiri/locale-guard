// ICU MessageFormat: arguments, plural / selectordinal / select with options, # and apostrophe
// quoting (ICU's "double optional" mode: '' is a quote, '{...}' is literal text).

export type IcuNode =
  | { type: "text"; value: string }
  | { type: "arg"; name: string; format?: string }
  | { type: "plural"; name: string; ordinal: boolean; offset: number; options: Map<string, IcuNode[]> }
  | { type: "select"; name: string; options: Map<string, IcuNode[]> }
  | { type: "pound" };

export class IcuError extends Error {
  offset: number;
  constructor(message: string, offset: number) {
    super(message);
    this.offset = offset;
  }
}

const SIMPLE_TYPES = new Set(["number", "date", "time", "spellout", "ordinal", "duration"]);

export function parseIcu(text: string): IcuNode[] {
  let i = 0;
  const ws = () => { while (i < text.length && /\s/.test(text[i])) i++; };
  const ident = (what: string): string => {
    ws();
    const m = /^[^\s{}#,=:'<>]+/u.exec(text.slice(i));
    if (!m) throw new IcuError(`expected ${what}`, i);
    i += m[0].length;
    return m[0];
  };

  const message = (inPlural: boolean, depth: number): IcuNode[] => {
    const nodes: IcuNode[] = [];
    let buf = "";
    const flush = () => { if (buf) { nodes.push({ type: "text", value: buf }); buf = ""; } };
    while (i < text.length) {
      const c = text[i];
      if (c === "'") {
        const next = text[i + 1];
        if (next === "'") { buf += "'"; i += 2; continue; }
        if (next === "{" || next === "}" || (inPlural && next === "#") || next === "|") {
          // Quoted literal text up to the next single apostrophe ('' inside stays one apostrophe).
          i++;
          for (;;) {
            if (i >= text.length) { break; }
            if (text[i] === "'") {
              if (text[i + 1] === "'") { buf += "'"; i += 2; continue; }
              i++;
              break;
            }
            buf += text[i++];
          }
          continue;
        }
        buf += "'";
        i++;
        continue;
      }
      if (c === "{") {
        flush();
        nodes.push(argument(inPlural, depth));
        continue;
      }
      if (c === "}") {
        if (depth === 0) throw new IcuError("'}' without a matching '{'", i);
        break;
      }
      if (c === "#" && inPlural) {
        flush();
        nodes.push({ type: "pound" });
        i++;
        continue;
      }
      buf += c;
      i++;
    }
    flush();
    return nodes;
  };

  const options = (inPlural: boolean, depth: number, allowOffset: boolean, label: string): { offset: number; options: Map<string, IcuNode[]> } => {
    const opts = new Map<string, IcuNode[]>();
    let offset = 0;
    ws();
    if (allowOffset && text.startsWith("offset:", i)) {
      i += 7;
      ws();
      const m = /^\d+/.exec(text.slice(i));
      if (!m) throw new IcuError("expected a number after offset:", i);
      offset = Number(m[0]);
      i += m[0].length;
    }
    for (;;) {
      ws();
      if (text[i] === "}") break;
      if (i >= text.length) throw new IcuError(`{${label}, ...} is never closed`, i);
      const start = i;
      let key: string;
      if (text[i] === "=") {
        const m = /^=-?\d+(\.\d+)?/.exec(text.slice(i));
        if (!m) throw new IcuError("expected a number after '='", i);
        key = m[0];
        i += m[0].length;
      } else key = ident("an option keyword (one, other, male...)");
      ws();
      if (text[i] !== "{") throw new IcuError(`expected '{' after the option "${key}"`, i);
      if (opts.has(key)) throw new IcuError(`the option "${key}" appears twice`, start);
      i++;
      const body = message(inPlural, depth + 1);
      if (text[i] !== "}") throw new IcuError(`the option "${key}" is never closed`, start);
      i++;
      opts.set(key, body);
    }
    if (opts.size === 0) throw new IcuError("no options", i);
    return { offset, options: opts };
  };

  const argument = (inPlural: boolean, depth: number): IcuNode => {
    const open = i;
    i++;
    const name = ident("an argument name");
    ws();
    if (text[i] === "}") { i++; return { type: "arg", name }; }
    if (text[i] !== ",") throw new IcuError(`expected ',' or '}' after {${name}`, i);
    i++;
    const type = ident("an argument type");
    ws();
    if (type === "plural" || type === "selectordinal" || type === "select") {
      if (text[i] !== ",") throw new IcuError(`expected ',' after ${type}`, i);
      i++;
      const isPlural = type !== "select";
      const { offset, options: opts } = options(isPlural || inPlural, depth, isPlural, `${name}, ${type}`);
      if (text[i] !== "}") throw new IcuError(`{${name}, ${type}, ...} is never closed`, open);
      i++;
      if (!opts.has("other")) throw new IcuError(`{${name}, ${type}} has no "other" option, which ICU requires`, open);
      return isPlural ? { type: "plural", name, ordinal: type === "selectordinal", offset, options: opts }
        : { type: "select", name, options: opts };
    }
    if (!SIMPLE_TYPES.has(type)) throw new IcuError(`unknown argument type "${type}"`, i);
    let format = type;
    if (text[i] === ",") {
      // A style, possibly a skeleton with nested braces, up to the matching '}'.
      let depthHere = 0;
      const start = ++i;
      for (; i < text.length; i++) {
        if (text[i] === "{") depthHere++;
        else if (text[i] === "}") { if (depthHere === 0) break; depthHere--; }
      }
      format += "," + text.slice(start, i).trim();
    }
    if (text[i] !== "}") throw new IcuError(`{${name}, ${type}} is never closed`, open);
    i++;
    return { type: "arg", name, format };
  };

  const nodes = message(false, 0);
  if (i < text.length) throw new IcuError("unexpected '}'", i);
  return nodes;
}

/** Does this text use ICU syntax at all (an argument with a type, or a plain {name})? */
export function looksLikeIcu(text: string): boolean {
  return /\{\s*[^\s{}#,]+\s*(,\s*(plural|select|selectordinal|number|date|time)\b|\})/.test(text) && !/\{\{/.test(text);
}

export interface IcuSummary {
  args: string[]; // every argument name, nested ones included, in order
  plurals: { name: string; ordinal: boolean; keys: string[] }[];
  selects: { name: string; keys: string[] }[];
  pounds: number;
  text: string; // the readable text of every branch, for script and glossary checks
}

export function summarize(nodes: IcuNode[]): IcuSummary {
  const s: IcuSummary = { args: [], plurals: [], selects: [], pounds: 0, text: "" };
  const walk = (ns: IcuNode[]) => {
    for (const n of ns) {
      if (n.type === "text") s.text += n.value;
      else if (n.type === "pound") { s.pounds++; s.text += " "; }
      else if (n.type === "arg") { s.args.push(n.name); s.text += " "; }
      else {
        s.args.push(n.name);
        if (n.type === "plural") s.plurals.push({ name: n.name, ordinal: n.ordinal, keys: [...n.options.keys()] });
        else s.selects.push({ name: n.name, keys: [...n.options.keys()] });
        for (const body of n.options.values()) { walk(body); s.text += " "; }
      }
    }
  };
  walk(nodes);
  return s;
}

/** The text of each plural / select branch (with its path), to compare branch by branch. */
export function branches(nodes: IcuNode[], path = ""): { path: string; nodes: IcuNode[] }[] {
  const out: { path: string; nodes: IcuNode[] }[] = [];
  for (const n of nodes) {
    if (n.type === "plural" || n.type === "select") {
      for (const [k, body] of n.options) {
        const p = `${path}${n.name}=${k}/`;
        out.push({ path: p, nodes: body });
        out.push(...branches(body, p));
      }
    }
  }
  return out;
}
