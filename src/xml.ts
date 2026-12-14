// A small XML reader for translation files: elements, attributes, text, CDATA, comments and
// entities, with the line each element starts on. No DTDs, no namespaces beyond keeping prefixes.

import { ParseError } from "./types.ts";

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  line: number;
}
export type XmlNode = XmlElement | string;

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export function decodeEntities(text: string, line = 0): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (!Number.isFinite(code) || code > 0x10ffff) throw new ParseError(`bad character reference ${whole}`, line);
      return String.fromCodePoint(code);
    }
    if (name in ENTITIES) return ENTITIES[name];
    throw new ParseError(`unknown entity ${whole}`, line);
  });
}

export function parseXml(text: string): XmlElement {
  let i = 0;
  let line = 1;
  const advance = (to: number) => {
    for (let k = i; k < to; k++) if (text.charCodeAt(k) === 10) line++;
    i = to;
  };
  const expectIndex = (marker: string, what: string) => {
    const at = text.indexOf(marker, i);
    if (at < 0) throw new ParseError(`unclosed ${what}`, line);
    return at;
  };
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  const root: XmlElement = { name: "#document", attrs: {}, children: [], line: 1 };
  const stack: XmlElement[] = [root];
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt < 0) {
      pushText(stack, decodeEntities(text.slice(i), line));
      advance(text.length);
      break;
    }
    if (lt > i) {
      pushText(stack, decodeEntities(text.slice(i, lt), line));
      advance(lt);
    }
    if (text.startsWith("<!--", i)) {
      advance(expectIndex("-->", "comment") + 3);
    } else if (text.startsWith("<![CDATA[", i)) {
      const end = expectIndex("]]>", "CDATA section");
      pushText(stack, text.slice(i + 9, end));
      advance(end + 3);
    } else if (text.startsWith("<?", i)) {
      advance(expectIndex("?>", "processing instruction") + 2);
    } else if (text.startsWith("<!", i)) {
      // A DOCTYPE, possibly with an internal subset in brackets.
      let depth = 0;
      let k = i + 2;
      for (; k < text.length; k++) {
        const c = text[k];
        if (c === "[") depth++;
        else if (c === "]") depth--;
        else if (c === ">" && depth <= 0) break;
      }
      advance(k + 1);
    } else if (text[i + 1] === "/") {
      const end = expectIndex(">", "end tag");
      const name = text.slice(i + 2, end).trim();
      const open = stack.pop();
      if (!open || open === root || open.name !== name) {
        throw new ParseError(`</${name}> does not match ${open && open !== root ? `<${open.name}> from line ${open.line}` : "any open element"}`, line);
      }
      advance(end + 1);
    } else {
      const startLine = line;
      let k = i + 1;
      let quote = "";
      for (; k < text.length; k++) {
        const c = text[k];
        if (quote) {
          if (c === quote) quote = "";
        } else if (c === '"' || c === "'") quote = c;
        else if (c === ">") break;
      }
      if (k >= text.length) throw new ParseError("unclosed start tag", startLine);
      let inner = text.slice(i + 1, k);
      const selfClosing = inner.endsWith("/");
      if (selfClosing) inner = inner.slice(0, -1);
      const nameMatch = /^[^\s/>]+/.exec(inner);
      if (!nameMatch) throw new ParseError("element without a name", startLine);
      const el: XmlElement = { name: nameMatch[0], attrs: {}, children: [], line: startLine };
      const attrRe = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let rest = inner.slice(nameMatch[0].length);
      let m: RegExpExecArray | null;
      while ((m = attrRe.exec(rest))) el.attrs[m[1]] = decodeEntities(m[3] ?? m[4] ?? "", startLine);
      rest = rest.replace(attrRe, "").trim();
      if (rest) throw new ParseError(`can't read attributes "${rest.slice(0, 20)}" of <${el.name}>`, startLine);
      stack[stack.length - 1].children.push(el);
      if (!selfClosing) stack.push(el);
      advance(k + 1);
    }
  }
  if (stack.length > 1) {
    const open = stack[stack.length - 1];
    throw new ParseError(`<${open.name}> is never closed`, open.line);
  }
  const top = root.children.find((c): c is XmlElement => typeof c !== "string");
  if (!top) throw new ParseError("no root element", 1);
  return top;
}

function pushText(stack: XmlElement[], text: string): void {
  const kids = stack[stack.length - 1].children;
  if (typeof kids[kids.length - 1] === "string") kids[kids.length - 1] += text;
  else if (text) kids.push(text);
}

export function elements(el: XmlElement, name?: string): XmlElement[] {
  return el.children.filter((c): c is XmlElement => typeof c !== "string" && (!name || c.name === name));
}

export function textOf(el: XmlElement): string {
  return el.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
}

/** The element's content as markup text: text as is, child elements as tags (for inline markup). */
export function innerMarkup(el: XmlElement): string {
  return el.children.map((c) => (typeof c === "string" ? c : outerMarkup(c))).join("");
}

function outerMarkup(el: XmlElement): string {
  const attrs = Object.entries(el.attrs).map(([k, v]) => ` ${k}="${v.replace(/"/g, "&quot;")}"`).join("");
  return el.children.length ? `<${el.name}${attrs}>${innerMarkup(el)}</${el.name}>` : `<${el.name}${attrs}/>`;
}
