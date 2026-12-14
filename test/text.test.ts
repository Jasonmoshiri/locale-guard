import assert from "node:assert/strict";
import { test } from "node:test";
import { IcuError, parseIcu, summarize } from "../src/icu.ts";
import { stripTokens, tokens } from "../src/placeholders.ts";
import { bidiIssues, firstStrong, isRtl, rtlIssues, scriptIssues } from "../src/scripts.ts";

test("ICU: arguments, plurals, selects and quoting", () => {
  const s = summarize(parseIcu("{n, plural, offset:1 =0 {none} one {# file in {dir}} other {# files}} for {who}"));
  assert.deepEqual(s.args, ["n", "dir", "who"]);
  assert.deepEqual(s.plurals, [{ name: "n", ordinal: false, keys: ["=0", "one", "other"] }]);
  assert.equal(s.pounds, 2);
  // '' is an apostrophe; '{...}' is literal text.
  assert.equal(summarize(parseIcu("It''s '{literal}' {x}")).text, "It's {literal}  ");
  assert.equal(summarize(parseIcu("l'été")).text, "l'été");
  assert.deepEqual(summarize(parseIcu("{d, date, ::yyyyMMMd}")).args, ["d"]);
});

test("ICU: errors name the problem and where", () => {
  const err = (t: string) => { try { parseIcu(t); } catch (e) { return e as IcuError; } assert.fail("no error"); };
  assert.match(err("{n, plural, one {x}").message, /no "other"|never closed|unclosed/);
  assert.match(err("{n, plural, one {x} one {y} other {z}}").message, /appears twice/);
  assert.match(err("{n, plural, one {x} other {y}").message, /never closed/);
  assert.match(err("{gender, select, male {x}}").message, /no "other"/);
  assert.match(err("text }").message, /without a matching/);
  assert.match(err("{n, nmber}").message, /unknown argument type/);
  assert.equal(err("ab {").offset, 4);
});

test("placeholders: printf, Python, Rails, i18next, Apple and tags", () => {
  const keys = (t: string, mode: "printf" | "braces" | "icu" = "braces") => tokens(t, mode).map((x) => x.key);
  assert.deepEqual(keys("%1$s has %2$d files, %s %lld %@ %%"), ["1$s", "2$d", "s", "lld", "@"]);
  assert.deepEqual(keys("100% sure, 50 % off"), []);
  assert.deepEqual(keys("%(name)s and %(count)d"), ["%(name)", "%(count)"]);
  assert.deepEqual(keys("%{name} or %<count>d"), ["%{name}", "%{count}"]);
  assert.deepEqual(keys("{{ name }} and {{count, number}} $t(other.key)"), ["{{name}}", "{{count}}", "$t(other.key)"]);
  assert.deepEqual(keys("%#@files@ in %@", "printf"), ["%#@files@", "@"]);
  assert.deepEqual(keys("{0} and {name}"), ["{0}", "{name}"]);
  assert.deepEqual(keys("{0} and {name}", "printf"), []);
  assert.deepEqual(keys('<b>x</b> <a href="u">y</a> <x id="1"/> <g id="2">z</g>'), ["<b>", "</b>", "<a>", "</a>", '<x id="1"/>', '<g id="2">', "</g>"]);
  assert.equal(stripTokens("Hi %s, <b>you</b>", tokens("Hi %s, <b>you</b>", "printf")).replace(/\s+/g, " "), "Hi , you ");
});

test("scripts: wrong script and look-alike letters", () => {
  assert.equal(scriptIssues("Сохранить изменения", "de")[0].severity, "error");
  assert.deepEqual(scriptIssues("Speichern", "de"), []);
  assert.equal(scriptIssues("Email", "ru")[0].severity, "warning"); // one Latin word: often a kept term
  assert.equal(scriptIssues("Save changes now", "ja")[0].severity, "error");
  assert.deepEqual(scriptIssues("設定", "ja"), []);
  assert.deepEqual(scriptIssues("ОК", "ru"), []);
  const mixed = scriptIssues("Pаssword", "en"); // Cyrillic а
  assert.equal(mixed[0].rule, "mixed-script");
  assert.match(mixed[0].message, /U\+0430/);
  assert.deepEqual(scriptIssues("Wi-Fi ネットワーク", "ja"), []);
});

test("bidi controls must close", () => {
  assert.deepEqual(bidiIssues("⁧abc⁩ def"), []);
  assert.deepEqual(bidiIssues("‫abc‬"), []);
  assert.equal(bidiIssues("⁧abc").length, 1);
  assert.equal(bidiIssues("abc‬")[0].severity, "error");
  assert.deepEqual(bidiIssues("‮abc‬").map((i) => i.severity), ["warning"]);
  // A PDI closes the isolate and any embedding opened inside it.
  assert.deepEqual(bidiIssues("⁦a‫b⁩"), []);
});

test("right-to-left: direction, brackets, letters, punctuation, ZWNJ", () => {
  assert.equal(isRtl("fa"), true);
  assert.equal(isRtl("ar-EG"), true);
  assert.equal(isRtl("ku-Arab"), true);
  assert.equal(isRtl("ckb"), true);
  assert.equal(isRtl("uz-Latn"), false);
  const rules = (text: string, locale: string, ph: { raw: string; at: number; numeric: boolean }[] = []) =>
    rtlIssues(text, text.replace(/\{\w+\}/g, " "), locale, firstStrong(text, ph)).map((i) => i.rule);

  assert.deepEqual(rules("{name} فایل را حذف کرد", "fa", [{ raw: "{name}", at: 0, numeric: false }]), ["rtl-first-strong"]);
  assert.deepEqual(rules("‏{name} فایل را حذف کرد", "fa", [{ raw: "{name}", at: 1, numeric: false }]), []);
  assert.deepEqual(rules("{count} فایل", "fa", [{ raw: "{count}", at: 0, numeric: true }]), []);
  assert.deepEqual(rules("Acme را ارتقا دهید", "fa"), ["rtl-first-strong"]);

  assert.deepEqual(rules("جستجو )عنوان(", "fa"), ["brackets"]);
  assert.deepEqual(rules("جستجو (عنوان)", "fa"), []);
  assert.deepEqual(rules("»عنوان« را", "fa"), ["brackets"]);

  assert.deepEqual(rules("يادداشت", "fa"), ["arabic-letters"]);
  assert.deepEqual(rules("كتاب", "fa"), ["arabic-letters"]);
  assert.deepEqual(rules("فایل ٤", "fa"), ["arabic-letters"]);
  assert.deepEqual(rules("ملف ی", "ar"), ["arabic-letters"]);
  assert.deepEqual(rules("ملف ۴", "ar"), ["arabic-letters"]);
  assert.deepEqual(rules("ملف 4 و ٤", "ar"), ["digits"]);

  assert.deepEqual(rules("آیا مطمئن هستید?", "fa"), ["rtl-punctuation"]);
  assert.deepEqual(rules("آیا مطمئن هستید؟", "fa"), []);
  assert.deepEqual(rules("האם אתה בטוח?", "he"), []); // Hebrew uses the Latin question mark

  assert.deepEqual(rules("ذخیره می شود", "fa"), ["persian-zwnj"]);
  assert.deepEqual(rules("ذخیره می‌شود", "fa"), []);
  assert.deepEqual(rules("فایل ها", "fa"), ["persian-zwnj"]);
  assert.deepEqual(rules("ذخیره ی تغییرات", "fa"), ["persian-zwnj"]);
  assert.deepEqual(rules("همگام سازی", "fa"), ["persian-zwnj"]);
});
