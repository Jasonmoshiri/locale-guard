import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { main } from "../src/cli.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "locale-guard-"));
  dirs.push(dir);
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  return dir.replaceAll("\\", "/");
}

/** Run the CLI and capture what it prints. */
async function cli(args: string[], cwd: string): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const w1 = process.stdout.write.bind(process.stdout);
  const w2 = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((s: string) => { out += s; return true; }) as typeof process.stdout.write;
  process.stderr.write = ((s: string) => { err += s; return true; }) as typeof process.stderr.write;
  try {
    return { code: await main(args, cwd), out, err };
  } finally {
    process.stdout.write = w1;
    process.stderr.write = w2;
  }
}

const APP = {
  "locales/en.json": '{\n  "hi": "Hello {name}",\n  "bye": "Goodbye"\n}\n',
  "locales/fa.json": '{\n  "hi": "‏{name} سلام",\n  "bye": "خداحافظ"\n}\n',
  "src/app.json": '{"not": "a translation"}',
  "locale-guard.json": '{ "keep": ["Acme"] }',
};

test("a clean project passes; folders are scanned for translation files only", async () => {
  const dir = project(APP);
  const r = await cli(["--format", "json"], dir);
  assert.equal(r.code, 0);
  const report = JSON.parse(r.out);
  assert.equal(report.files, 2);
  assert.equal(report.errors, 0);
});

test("problems fail the run, in each output format", async () => {
  const dir = project({ ...APP, "locales/fa.json": '{\n  "hi": "سلام",\n  "bye": "خداحافظ?"\n}\n' });
  const text = await cli([], dir);
  assert.equal(text.code, 1);
  assert.match(text.out, /locales\/fa\.json\n\s+2\s+error\s+placeholders\s+\[fa\] "hi": drops \{name\}/);
  assert.match(text.out, /1 error, 1 warning in 2 files/);
  const gh = await cli(["--format", "github"], dir);
  assert.match(gh.out, /^::error file=locales\/fa\.json,line=2,title=locale-guard placeholders::\[fa\] "hi": drops \{name\}$/m);
  const md = await cli(["--format", "markdown"], dir);
  assert.match(md.out, /^<!-- locale-guard -->/);
  assert.match(md.out, /\*\*1 error\*\*, 1 warning/);
  assert.equal((await cli(["--fail-on", "never"], dir)).code, 0);
  assert.equal((await cli(["--rule", "placeholders=warning"], dir)).code, 0);
  assert.equal((await cli(["--rule", "placeholders=warning", "--fail-on", "warning"], dir)).code, 1);
});

test("usage errors exit with 2", async () => {
  const dir = project(APP);
  assert.equal((await cli(["--rule", "nope=error"], dir)).code, 2);
  assert.equal((await cli(["missing-folder"], dir)).code, 2);
  assert.equal((await cli(["--fail-on", "sometimes"], dir)).code, 2);
  const r = await cli(["--wat"], dir);
  assert.equal(r.code, 2);
});

test("rules and plurals commands", async () => {
  const rules = await cli(["rules"], "/");
  assert.match(rules.out, /^rtl-first-strong\s+Right-to-left text/m);
  assert.match(rules.out, /plural-rare .*off by default/);
  const pl = await cli(["plurals", "ar", "pl"], "/");
  assert.match(pl.out, /Arabic \(ar\)\n\s+cardinal\s+zero \(0\)\s+one \(1\)\s+two \(2\)\s+few \(3, 4, 5/);
  assert.match(pl.out, /Polish \(pl\)/);
});

test("--since reports only what the change adds", async () => {
  const dir = project({ ...APP, "locales/fa.json": '{\n  "hi": "سلام",\n  "bye": "خداحافظ"\n}\n' });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base");
  // The old problem (hi drops {name}) stays; the change adds a reversed bracket.
  writeFileSync(join(dir, "locales/en.json"), '{\n  "hi": "Hello {name}",\n  "bye": "Goodbye (for now)"\n}\n');
  writeFileSync(join(dir, "locales/fa.json"), '{\n  "hi": "سلام",\n  "bye": "خداحافظ )فعلاً("\n}\n');
  const all = JSON.parse((await cli(["--format", "json"], dir)).out);
  const added = JSON.parse((await cli(["--format", "json", "--since", "HEAD"], dir)).out);
  assert.deepEqual(all.findings.map((f: { rule: string }) => f.rule).sort(), ["brackets", "placeholders"]);
  assert.deepEqual(added.findings.map((f: { rule: string }) => f.rule), ["brackets"]);
  assert.equal((await cli(["--since", "no-such-ref"], dir)).code, 2);
});
