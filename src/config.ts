// locale-guard.json: the source language, which files, rule levels, the glossary and length limits.

import { existsSync, readFileSync } from "node:fs";
import { type KeepTerm, type Options, type RuleLevel, RULES, defaultOptions } from "./checks.ts";

export interface FileConfig {
  sourceLocale?: string;
  files?: string[];
  rules?: Record<string, RuleLevel>;
  /** Terms that stay as they are (brands, product names): "Acme" or { term, allow: { fa: ["آکمه"] } }. */
  keep?: (string | KeepTerm)[];
  /** Approved translations per locale: { "de": { "workspace": "Arbeitsbereich" } }. */
  terms?: Record<string, Record<string, string | string[]>>;
  /** Warn when a translation is longer than ratio × the source and slack characters more; false turns it off. */
  length?: { ratio?: number; slack?: number } | false;
  /** Hard limits in characters by key. */
  maxLength?: Record<string, number>;
  /** Keys whose translation may equal the source. */
  allowSame?: string[];
}

export class ConfigError extends Error {}

export function readConfig(path: string | undefined, cwd: string): { options: Options; files: string[] } {
  const options = defaultOptions();
  const file = path ?? `${cwd}/locale-guard.json`;
  if (!existsSync(file)) {
    if (path) throw new ConfigError(`no such config file: ${path}`);
    return { options, files: [] };
  }
  let raw: FileConfig;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new ConfigError(`${file} is not valid JSON: ${(e as Error).message}`);
  }
  if (raw.sourceLocale) options.sourceLocale = raw.sourceLocale;
  for (const [rule, level] of Object.entries(raw.rules ?? {})) {
    if (!RULES[rule]) throw new ConfigError(`unknown rule "${rule}" in ${file}; see locale-guard rules`);
    if (!["error", "warning", "off"].includes(level)) throw new ConfigError(`rule "${rule}": use "error", "warning" or "off"`);
    options.rules[rule] = level;
  }
  options.keep = (raw.keep ?? []).map((k) => (typeof k === "string" ? { term: k } : k));
  options.terms = Object.fromEntries(Object.entries(raw.terms ?? {}).map(([loc, map]) =>
    [loc, Object.fromEntries(Object.entries(map).map(([t, v]) => [t, Array.isArray(v) ? v : [v]]))]));
  if (raw.length === false) options.length = false;
  else if (raw.length) options.length = { ratio: raw.length.ratio ?? 2.5, slack: raw.length.slack ?? 20 };
  options.maxLength = raw.maxLength ?? {};
  options.allowSame = raw.allowSame ?? [];
  return { options, files: raw.files ?? [] };
}
