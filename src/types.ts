// The shared shapes: a catalog of messages for one locale, the units in it, and findings.

export type Severity = "error" | "warning";

export interface Unit {
  /** The key that pairs this message across locales (with context, for gettext). */
  id: string;
  /** The message, for a simple string. */
  text?: string;
  /** Plural forms by category (one, few, other...), or `var.category` for Apple variables, or `0`, `1`... for gettext. */
  forms?: Record<string, string>;
  /** The source text, for formats that carry it next to the translation (gettext, XLIFF, String Catalogs). */
  source?: string;
  sourceForms?: Record<string, string>;
  line: number;
  /** Characters allowed, from XLIFF `maxwidth` or the config. */
  maxWidth?: number;
  /** gettext flags (c-format, fuzzy...) and the like. */
  flags?: string[];
  /** The text as written in the file, before unescaping, where escaping rules matter (Android). */
  raw?: string;
}

export interface Catalog {
  file: string;
  format: string;
  locale: string;
  /** The locale the source text is in, when the file says (XLIFF, gettext, String Catalogs). */
  sourceLocale?: string;
  units: Unit[];
  /** File-level facts: the gettext Plural-Forms header and the line it is on. */
  pluralForms?: { expr: string; nplurals: number; line: number };
  problems: Finding[];
}

export interface Finding {
  rule: string;
  severity: Severity;
  file: string;
  line: number;
  locale: string;
  id: string;
  message: string;
}

export function finding(rule: string, severity: Severity, at: { file: string; line: number; locale: string; id: string },
  message: string): Finding {
  return { rule, severity, file: at.file, line: at.line, locale: at.locale, id: at.id, message };
}

export class ParseError extends Error {
  line: number;
  constructor(message: string, line: number) {
    super(message);
    this.line = line;
  }
}
