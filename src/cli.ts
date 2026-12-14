// locale-guard command line.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { RULES, checkFamilies, type RuleLevel } from "./checks.ts";
import { ConfigError, readConfig } from "./config.ts";
import { GitError, mergeBase, showAt } from "./git.ts";
import { collect, load } from "./load.ts";
import { categories, integers, examples, languageName, supported } from "./plurals.ts";
import { github, json, markdown, summarize, text } from "./report.ts";
import type { Finding } from "./types.ts";

export const VERSION = "0.1.0";

const HELP = `locale-guard ${VERSION}: check translation files, right-to-left languages included

  locale-guard [check] [files or folders...]
      [--config locale-guard.json] [--source-locale en]
      [--since <git ref>] [--fail-on error|warning|never]
      [--format text|markdown|json|github] [--markdown file] [--json file]
      [--rule name=error|warning|off ...]
    Reads JSON (ICU, i18next, ARB), YAML (Rails), gettext PO, XLIFF 1.2 and 2.0, Android
    strings.xml, Apple .strings, .stringsdict and .xcstrings. Folders are scanned; the locale
    comes from the path (fa.json, locales/fa/, values-fa/, fa.lproj/) or the file itself.
    --since reports only problems the change adds compared with that revision.
    Exit code 1 when there are problems at the --fail-on level (default error), 2 on usage errors.

  locale-guard rules
    List the rules.

  locale-guard plurals <locale...>
    Show the plural forms a language needs, with example numbers.
`;

class UsageError extends Error {}

function key(f: Finding): string {
  return `${f.rule}|${f.file}|${f.locale}|${f.id}|${f.message}`;
}

/** Findings in `now` that `before` doesn't have (counting duplicates). */
export function introduced(now: Finding[], before: Finding[]): Finding[] {
  const seen = new Map<string, number>();
  for (const f of before) seen.set(key(f), (seen.get(key(f)) ?? 0) + 1);
  return now.filter((f) => {
    const n = seen.get(key(f)) ?? 0;
    if (n > 0) {
      seen.set(key(f), n - 1);
      return false;
    }
    return true;
  });
}

function check(argv: string[], cwd: string): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: "string" },
      "source-locale": { type: "string" },
      since: { type: "string" },
      "fail-on": { type: "string", default: "error" },
      format: { type: "string" },
      markdown: { type: "string" },
      json: { type: "string" },
      rule: { type: "string", multiple: true },
      "no-color": { type: "boolean" },
    },
  });
  const failOn = values["fail-on"];
  if (!["error", "warning", "never"].includes(failOn)) throw new UsageError("--fail-on is error, warning or never");
  const { options, files: configured } = readConfig(values.config, cwd);
  if (values["source-locale"]) options.sourceLocale = values["source-locale"];
  for (const r of values.rule ?? []) {
    const [name, level] = r.split("=");
    if (!RULES[name]) throw new UsageError(`unknown rule "${name}"; see locale-guard rules`);
    if (!["error", "warning", "off"].includes(level)) throw new UsageError(`--rule ${name}=error|warning|off`);
    options.rules[name] = level as RuleLevel;
  }
  let paths: string[];
  try {
    paths = collect(positionals.length ? positionals : configured, cwd);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  // Paths stay relative to where the command runs, so reports and --since compare alike.
  let findings = checkFamilies(load(paths, options.sourceLocale, (p) => readFileSync(join(cwd, p))), options);
  if (values.since) {
    const base = mergeBase(values.since, cwd);
    const before = checkFamilies(load(paths, options.sourceLocale, (p) => showAt(base, p, cwd)), options);
    findings = introduced(findings, before);
  }
  const summary = summarize(findings, paths.length);
  const format = values.format ?? "text";
  const color = format === "text" && !values["no-color"] && process.stdout.isTTY === true && !process.env.NO_COLOR;
  const render: Record<string, () => string> = { text: () => text(summary, color), markdown: () => markdown(summary), json: () => json(summary), github: () => github(summary) };
  if (!render[format]) throw new UsageError("--format is text, markdown, json or github");
  process.stdout.write(render[format]());
  if (values.markdown) writeFileSync(values.markdown, markdown(summary));
  if (values.json) writeFileSync(values.json, json(summary));
  if (failOn === "never") return 0;
  return summary.errors > 0 || (failOn === "warning" && summary.warnings > 0) ? 1 : 0;
}

function rules(): number {
  const width = Math.max(...Object.keys(RULES).map((r) => r.length));
  for (const [name, r] of Object.entries(RULES)) {
    process.stdout.write(`${name.padEnd(width)}  ${r.what}${r.on ? "" : " (off by default)"}\n`);
  }
  return 0;
}

function plurals(locales: string[]): number {
  if (!locales.length) throw new UsageError("name one or more locales: locale-guard plurals fa ar he");
  for (const l of locales) {
    if (!supported(l)) {
      process.stdout.write(`${l}: not a locale this Node knows\n`);
      continue;
    }
    process.stdout.write(`${languageName(l)} (${l})\n`);
    for (const ordinal of [false, true]) {
      const nums = integers(l, ordinal);
      const cats = categories(l, ordinal);
      process.stdout.write(`  ${ordinal ? "ordinal " : "cardinal"}  ${cats.map((c) => `${c}${nums.get(c)?.length ? ` (${examples(nums.get(c)!, 5)})` : c === "other" ? " (fractions)" : " (rare)"}`).join("  ")}\n`);
    }
  }
  return 0;
}

export async function main(argv: string[], cwd = process.cwd().replaceAll("\\", "/")): Promise<number> {
  try {
    process.stdout.setDefaultEncoding?.("utf8");
    const [cmd, ...rest] = argv;
    if (cmd === "--help" || cmd === "-h" || cmd === "help") {
      process.stdout.write(HELP);
      return 0;
    }
    if (cmd === "--version" || cmd === "-v") {
      process.stdout.write(`${VERSION}\n`);
      return 0;
    }
    if (cmd === "rules") return rules();
    if (cmd === "plurals") return plurals(rest);
    return check(cmd === "check" ? rest : argv, cwd);
  } catch (e) {
    if (e instanceof UsageError || e instanceof ConfigError || e instanceof GitError || (e as { code?: string }).code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
      process.stderr.write(`locale-guard: ${(e as Error).message}\n`);
      return 2;
    }
    throw e;
  }
}

if (import.meta.main ?? process.argv[1]?.replace(/\\/g, "/").endsWith("/cli.ts")) {
  process.exitCode = await main(process.argv.slice(2));
}
