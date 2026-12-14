// XLIFF 1.2 and 2.0: source and target side by side. Inline codes (<x/>, <g>, <ph>, <pc>...) are kept
// as tags in the text, so the tag checks can compare them; maxwidth becomes a length limit.

import { type Catalog, finding, ParseError, type Unit } from "../types.ts";
import { elements, innerMarkup, parseXml, type XmlElement } from "../xml.ts";

export function readXliff(file: string, text: string, fallbackLocale: string): Catalog[] {
  let root: XmlElement;
  try {
    root = parseXml(text);
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    return [{ file, format: "xliff", locale: fallbackLocale, units: [], problems: [
      finding("syntax", "error", { file, line: e.line, locale: fallbackLocale, id: "" }, `not valid XML: ${e.message}`)] }];
  }
  const v2 = (root.attrs.version ?? "").startsWith("2");
  const catalogs: Catalog[] = [];
  if (v2) {
    const cat: Catalog = { file, format: "xliff2", locale: root.attrs.trgLang || fallbackLocale, sourceLocale: root.attrs.srcLang, units: [], problems: [] };
    for (const f of elements(root, "file")) walk2(f, cat, "");
    catalogs.push(cat);
  } else {
    for (const f of elements(root, "file")) {
      const cat: Catalog = { file, format: "xliff", locale: f.attrs["target-language"] || fallbackLocale, sourceLocale: f.attrs["source-language"], units: [], problems: [] };
      const body = elements(f, "body")[0] ?? f;
      walk1(body, cat);
      catalogs.push(cat);
    }
  }
  return catalogs;
}

function maxWidth(el: XmlElement): number | undefined {
  const w = el.attrs.maxwidth ?? el.attrs.maxWidth;
  const unit = el.attrs["size-unit"] ?? "pixel";
  return w && unit === "char" && /^\d+$/.test(w) ? Number(w) : undefined;
}

function walk1(el: XmlElement, cat: Catalog): void {
  for (const c of elements(el)) {
    if (c.name === "group") walk1(c, cat);
    else if (c.name === "trans-unit") {
      if (c.attrs.translate === "no") continue;
      const source = elements(c, "source")[0];
      const target = elements(c, "target")[0];
      if (!source) continue;
      const id = c.attrs.resname || c.attrs.id || `line ${c.line}`;
      const unit: Unit = { id, source: innerMarkup(source), line: (target ?? c).line, maxWidth: maxWidth(c) };
      if (target) unit.text = innerMarkup(target);
      if (target?.attrs.state === "needs-translation" || target?.attrs.state === "new") unit.flags = ["untranslated-state"];
      cat.units.push(unit); // no target at all: reported as missing
    }
  }
}

function walk2(el: XmlElement, cat: Catalog, prefix: string): void {
  for (const c of elements(el)) {
    if (c.name === "group") walk2(c, cat, prefix);
    else if (c.name === "unit") {
      if (c.attrs.translate === "no") continue;
      const segments = elements(c).filter((s) => s.name === "segment" || s.name === "ignorable");
      const many = segments.filter((s) => s.name === "segment").length > 1;
      segments.forEach((s, n) => {
        if (s.name !== "segment") return;
        const source = elements(s, "source")[0];
        const target = elements(s, "target")[0];
        if (!source) return;
        const id = `${prefix}${c.attrs.name || c.attrs.id}${many ? `#${s.attrs.id ?? n + 1}` : ""}`;
        cat.units.push({ id, source: innerMarkup(source), text: target ? innerMarkup(target) : undefined, line: (target ?? s).line,
          maxWidth: maxWidth(c), flags: s.attrs.state === "initial" && !target ? ["untranslated-state"] : undefined });
      });
    }
  }
}
