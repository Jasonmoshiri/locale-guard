// Reports: plain text for a terminal, Markdown for a pull-request summary, JSON, and GitHub
// workflow commands that put each finding on its line in the diff.

import { RULES } from "./checks.ts";
import type { Finding } from "./types.ts";

export const MARKER = "<!-- locale-guard -->";

export interface Summary {
  files: number;
  errors: number;
  warnings: number;
  findings: Finding[];
}

export function summarize(findings: Finding[], files: number): Summary {
  return {
    files,
    errors: findings.filter((f) => f.severity === "error").length,
    warnings: findings.filter((f) => f.severity === "warning").length,
    findings,
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function where(f: Finding): string {
  const parts = [f.locale && `[${f.locale}]`, f.id && `"${f.id}"`].filter(Boolean);
  return parts.length ? parts.join(" ") + ": " : "";
}

export function text(s: Summary, color = false): string {
  const paint = (code: number, t: string) => (color ? `\x1b[${code}m${t}\x1b[0m` : t);
  const lines: string[] = [];
  let file = "";
  for (const f of s.findings) {
    if (f.file !== file) {
      file = f.file;
      lines.push("", paint(1, file));
    }
    const sev = f.severity === "error" ? paint(31, "error  ") : paint(33, "warning");
    lines.push(`  ${String(f.line).padStart(4)}  ${sev}  ${paint(2, f.rule.padEnd(16))}  ${where(f)}${f.message}`);
  }
  lines.push("", `${plural(s.errors, "error")}, ${plural(s.warnings, "warning")} in ${plural(s.files, "file")}`);
  return lines.join("\n").replace(/^\n/, "") + "\n";
}

const cell = (t: string) => t.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").replace(/</g, "&lt;");

function table(findings: Finding[]): string[] {
  const rows = ["| File | Locale | Key | Rule | Problem |", "|---|---|---|---|---|"];
  for (const f of findings) {
    rows.push(`| \`${cell(f.file)}:${f.line}\` | ${cell(f.locale)} | ${f.id ? `\`${cell(f.id)}\`` : ""} | ${f.rule} | ${cell(f.message)} |`);
  }
  return rows;
}

export function markdown(s: Summary, limit = 100): string {
  const out = [MARKER, "### Translation check"];
  if (s.findings.length === 0) {
    out.push("", `No problems in ${plural(s.files, "file")}.`);
    return out.join("\n") + "\n";
  }
  out.push("", `**${plural(s.errors, "error")}**, ${plural(s.warnings, "warning")} in ${plural(s.files, "file")}.`);
  const byRule = new Map<string, number>();
  for (const f of s.findings) byRule.set(f.rule, (byRule.get(f.rule) ?? 0) + 1);
  out.push("", [...byRule].sort((a, b) => b[1] - a[1]).map(([r, n]) => `\`${r}\` ${n}`).join(" · "));
  const errors = s.findings.filter((f) => f.severity === "error");
  const warnings = s.findings.filter((f) => f.severity === "warning");
  if (errors.length) {
    out.push("", "#### Errors", "", ...table(errors.slice(0, limit)));
    if (errors.length > limit) out.push("", `…and ${errors.length - limit} more errors (run locale-guard locally for all).`);
  }
  if (warnings.length) {
    out.push("", "<details><summary>Warnings</summary>", "", ...table(warnings.slice(0, limit)));
    if (warnings.length > limit) out.push("", `…and ${warnings.length - limit} more warnings.`);
    out.push("", "</details>");
  }
  const rules = [...byRule.keys()].sort();
  out.push("", "<details><summary>What the rules mean</summary>", "", ...rules.map((r) => `- \`${r}\`: ${RULES[r]?.what ?? ""}`), "", "</details>");
  return out.join("\n") + "\n";
}

export function json(s: Summary): string {
  return JSON.stringify({ files: s.files, errors: s.errors, warnings: s.warnings, findings: s.findings }, null, 2) + "\n";
}

// https://docs.github.com/actions/reference/workflow-commands-for-github-actions
const esc = (t: string) => t.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escProp = (t: string) => esc(t).replace(/:/g, "%3A").replace(/,/g, "%2C");

export function github(s: Summary): string {
  return s.findings.map((f) =>
    `::${f.severity} file=${escProp(f.file)},line=${Math.max(f.line, 1)},title=${escProp(`locale-guard ${f.rule}`)}::${esc(where(f) + f.message)}`,
  ).join("\n") + (s.findings.length ? "\n" : "");
}
