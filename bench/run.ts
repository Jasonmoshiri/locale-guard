// The benchmark: check the clean corpus in nine formats (anything found is a false alarm), then plant
// one mistake at a time and see whether locale-guard reports it with the right rule.
//
//   node bench/run.ts [--out docs/results.md] [--per-class 30] [--seed 2026] [--dump folder]

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { checkFamilies, defaultOptions, type Options } from "../src/checks.ts";
import { introduced } from "../src/cli.ts";
import { load } from "../src/load.ts";
import type { Finding } from "../src/types.ts";
import { CONFIG, LOCALES, MESSAGES } from "./corpus.ts";
import { FILE_MUTATIONS, MESSAGE_MUTATIONS, pick, rng, type Rng } from "./mutations.ts";
import { type Corpus, type Files, type Format, FORMATS, write } from "./writers.ts";

const { values } = parseArgs({
  options: {
    out: { type: "string" },
    "per-class": { type: "string", default: "30" },
    seed: { type: "string", default: "2026" },
    dump: { type: "string" },
  },
});
const PER_CLASS = Number(values["per-class"]);
const SEED = Number(values.seed);

const options: Options = { ...defaultOptions(), keep: CONFIG.keep.map((term) => ({ term })), maxLength: CONFIG.maxLength };
const ALL = ["en", ...LOCALES];
const corpus: Corpus = Object.fromEntries(ALL.map((l) => [l, Object.fromEntries(Object.entries(MESSAGES).map(([id, m]) => [id, m[l as keyof typeof m]]))]));
const ids = Object.keys(MESSAGES);
const encoder = new TextEncoder();

function check(files: Files): Finding[] {
  const paths = [...files.keys()].sort();
  return checkFamilies(load(paths, "en", (p) => encoder.encode(files.get(p)!)), options);
}

const sameLanguage = (a: string, b: string) => a.toLowerCase().split(/[-_]/)[0] === b.toLowerCase().split(/[-_]/)[0];

// ---- clean files ----

const started = performance.now();
const clean = new Map<Format, { files: Files; findings: Finding[] }>();
for (const f of FORMATS) {
  const files = write(f, corpus);
  clean.set(f, { files, findings: check(files) });
  if (values.dump) for (const [p, t] of files) { mkdirSync(dirname(join(values.dump, p)), { recursive: true }); writeFileSync(join(values.dump, p), t); }
}

// ---- plants ----

interface Plant { cls: string; format: Format; locale: string; id: string; caught: boolean; rules: string[]; sample: string }
const plants: Plant[] = [];

/** Spread a class's plants over formats: shuffle each format's candidates, then take them in turn. */
function spread<T extends { format: Format }>(cands: T[], r: Rng, n: number): T[] {
  const by = new Map<Format, T[]>();
  for (const c of cands) by.set(c.format, [...(by.get(c.format) ?? []), c]);
  for (const list of by.values()) list.sort(() => r() - 0.5);
  const out: T[] = [];
  while (out.length < n && [...by.values()].some((l) => l.length)) {
    for (const list of by.values()) if (list.length && out.length < n) out.push(list.shift()!);
  }
  return out;
}

const shorten = (s: string) => (s.length > 90 ? s.slice(0, 87) + "…" : s).replace(/\n/g, "⏎").replace(/[‎‏‪-‮⁦-⁩]/g, (c) => `<U+${c.charCodeAt(0).toString(16).toUpperCase()}>`);

for (const [n, m] of MESSAGE_MUTATIONS.entries()) {
  const r = rng(SEED + n);
  const cands: { format: Format; locale: string; id: string }[] = [];
  for (const format of m.formats ?? FORMATS) for (const locale of LOCALES) for (const id of ids) {
    const probe = m.apply(corpus[locale][id], { locale, id, en: corpus.en[id], corpus, r: rng(1) });
    if (probe !== undefined && probe !== corpus[locale][id]) cands.push({ format, locale, id });
  }
  let planted = 0;
  for (const c of spread(cands, r, cands.length)) {
    if (planted === PER_CLASS) break;
    const text = m.apply(corpus[c.locale][c.id], { locale: c.locale, id: c.id, en: corpus.en[c.id], corpus, r })!;
    const mutated: Corpus = { ...corpus, [c.locale]: { ...corpus[c.locale], [c.id]: text } };
    const files = write(c.format, mutated);
    const base = clean.get(c.format)!.files;
    // A change the format doesn't write (an =0 case Android drops) is no mistake in that file.
    if ([...files].every(([p, t]) => base.get(p) === t)) continue;
    planted++;
    const found = introduced(check(files), clean.get(c.format)!.findings);
    const mine = found.filter((f) => !f.locale || sameLanguage(f.locale, c.locale));
    plants.push({ ...c, cls: m.cls, caught: mine.some((f) => m.expect.includes(f.rule)), rules: [...new Set(mine.map((f) => f.rule))], sample: shorten(text) });
  }
}

for (const [n, m] of FILE_MUTATIONS.entries()) {
  const r = rng(SEED + 100 + n);
  const cands: { format: Format; locale: string }[] = [];
  for (const format of m.formats) for (const locale of (m.cls === "Android apostrophe" ? ALL : LOCALES)) {
    if (m.apply(clean.get(format)!.files, { format, locale, r: rng(1) })) cands.push({ format, locale });
  }
  for (const c of spread(cands, r, PER_CLASS)) {
    const base = clean.get(c.format)!;
    const changed = m.apply(base.files, { ...c, r })!;
    const files = new Map([...base.files, ...changed]);
    const found = introduced(check(files), base.findings);
    const mine = found.filter((f) => !f.locale || sameLanguage(f.locale, c.locale));
    plants.push({ ...c, id: "", cls: m.cls, caught: mine.some((f) => m.expect.includes(f.rule)), rules: [...new Set(mine.map((f) => f.rule))], sample: "" });
  }
}
const seconds = (performance.now() - started) / 1000;

// ---- report ----

const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "–");
const cleanFiles = [...clean.values()].reduce((a, c) => a + c.files.size, 0);
const cleanErrors = [...clean.values()].flatMap((c) => c.findings).filter((f) => f.severity === "error");
const cleanWarnings = [...clean.values()].flatMap((c) => c.findings).filter((f) => f.severity === "warning");
const caught = plants.filter((p) => p.caught).length;

const lines: string[] = [
  "# Benchmark results",
  "",
  `Generated by \`node bench/run.ts\` (seed ${SEED}, up to ${PER_CLASS} plants per class). The corpus is a made-up notes app: ${ids.length} messages in English and ${LOCALES.length} translations (${LOCALES.join(", ")}), written out in ${FORMATS.length} formats.`,
  "",
  "## False alarms on the clean files",
  "",
  `${cleanFiles} files, ${ids.length * ALL.length} messages: **${cleanErrors.length} errors, ${cleanWarnings.length} warnings**.`,
  "",
  "| Format | Files | Errors | Warnings |",
  "|---|---:|---:|---:|",
  ...FORMATS.map((f) => {
    const c = clean.get(f)!;
    return `| ${f} | ${c.files.size} | ${c.findings.filter((x) => x.severity === "error").length} | ${c.findings.filter((x) => x.severity === "warning").length} |`;
  }),
  "",
  ...(cleanErrors.length || cleanWarnings.length ? ["Findings on clean files:", "", ...[...cleanErrors, ...cleanWarnings].map((f) => `- ${f.file}:${f.line} ${f.rule} [${f.locale}] ${f.id}: ${f.message}`), ""] : []),
  "## Planted mistakes",
  "",
  `One mistake per run, ${plants.length} runs. A plant counts as caught when a finding with the expected rule appears for that language and wasn't there on the clean files. **${caught} of ${plants.length} caught (${pct(caught, plants.length)}).**`,
  "",
  "| Mistake | Planted | Caught | Rule expected |",
  "|---|---:|---:|---|",
];
const classes = [...MESSAGE_MUTATIONS, ...FILE_MUTATIONS];
for (const m of classes) {
  const ps = plants.filter((p) => p.cls === m.cls);
  const c = ps.filter((p) => p.caught).length;
  lines.push(`| ${m.cls}: ${m.what.replace(/\|/g, "\\|")} | ${ps.length} | ${c} (${pct(c, ps.length)}) | ${m.expect.map((e) => `\`${e}\``).join(" or ")} |`);
}
lines.push("", "### By format", "", "| Format | Planted | Caught |", "|---|---:|---:|");
for (const f of FORMATS) {
  const ps = plants.filter((p) => p.format === f);
  const c = ps.filter((p) => p.caught).length;
  lines.push(`| ${f} | ${ps.length} | ${c} (${pct(c, ps.length)}) |`);
}
lines.push("", "### By language", "", "| Language | Planted | Caught |", "|---|---:|---:|");
for (const l of LOCALES) {
  const ps = plants.filter((p) => p.locale === l);
  const c = ps.filter((p) => p.caught).length;
  lines.push(`| ${l} | ${ps.length} | ${c} (${pct(c, ps.length)}) |`);
}
const missed = plants.filter((p) => !p.caught);
lines.push("", "### Missed", "");
if (!missed.length) lines.push("None.");
else {
  lines.push("| Mistake | Format | Language | Key | Planted text | Rules that fired |", "|---|---|---|---|---|---|");
  for (const p of missed) lines.push(`| ${p.cls} | ${p.format} | ${p.locale} | ${p.id || "(file)"} | ${p.sample.replace(/\|/g, "\\|") || ""} | ${p.rules.join(", ") || "none"} |`);
}
lines.push("", `Run time: ${seconds.toFixed(1)} s for ${plants.length + FORMATS.length} checks.`, "");

const report = lines.join("\n");
if (values.out) writeFileSync(values.out, report);
process.stdout.write(`clean: ${cleanErrors.length} errors, ${cleanWarnings.length} warnings in ${cleanFiles} files\n`);
process.stdout.write(`planted: ${caught}/${plants.length} caught (${pct(caught, plants.length)}) in ${seconds.toFixed(1)} s\n`);
for (const m of classes) {
  const ps = plants.filter((p) => p.cls === m.cls);
  process.stdout.write(`  ${m.cls.padEnd(32)} ${String(ps.filter((p) => p.caught).length).padStart(3)}/${ps.length}\n`);
}
if (missed.length) process.stdout.write(`missed:\n${missed.slice(0, 40).map((p) => `  ${p.cls} | ${p.format} | ${p.locale} | ${p.id} | ${p.sample} | ${p.rules.join(",")}`).join("\n")}\n`);
