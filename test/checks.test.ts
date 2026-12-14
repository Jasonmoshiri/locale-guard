import assert from "node:assert/strict";
import { test } from "node:test";
import { checkFamilies, defaultOptions, type Options } from "../src/checks.ts";
import { load } from "../src/load.ts";
import type { Finding } from "../src/types.ts";

function run(files: Record<string, string>, opts: Partial<Options> = {}): Finding[] {
  const enc = new TextEncoder();
  return checkFamilies(load(Object.keys(files), "en", (p) => enc.encode(files[p])), { ...defaultOptions(), ...opts });
}
const rules = (fs: Finding[]) => fs.map((f) => `${f.rule}:${f.id}`).sort();

test("ICU JSON: placeholders, plurals and selects per branch", () => {
  const fs = run({
    "l/en.json": JSON.stringify({
      a: "Hi {name}",
      b: "{n, plural, one {# file in {dir}} other {# files in {dir}}}",
      c: "{g, select, female {She} male {He} other {They}}",
      d: "{n, plural, =0 {None} one {One file} other {# files}}",
    }),
    "l/ru.json": JSON.stringify({
      a: "Привет, {nmae}",
      b: "{n, plural, one {файл в {dir}} few {# файла} many {# файлов в {dir}} other {# файла в {dir}}}",
      c: "{g, select, женский {Она} male {Он} other {Они}}",
      d: "{n, plural, =0 {Нет} one {# файл} few {# файла} many {# файлов} other {# файла}}",
    }),
  });
  assert.deepEqual(rules(fs), [
    "icu-select:c", "icu-select:c", // the translated key, and "female" now missing
    "placeholders:a", // {nmae} for {name}
    "placeholders:b", // the few form drops {dir}
    "plural-count:b", // Russian "one" is 1, 21, 31...: it needs #
  ]);
  assert.match(fs.find((f) => f.rule === "placeholders" && f.id === "a")!.message, /\{nmae\} where the source has \{name\}/);
});

test("i18next suffix plurals are grouped, and zero is allowed", () => {
  const fs = run({
    "locales/en/translation.json": JSON.stringify({ files_one: "{{count}} file", files_other: "{{count}} files", files_zero: "No files" }),
    "locales/pl/translation.json": JSON.stringify({ files_one: "{{count}} plik", files_other: "{{count}} pliku", files_zero: "Brak plików" }),
    "locales/ja/translation.json": JSON.stringify({ files_other: "{{count}} 件のファイル" }),
  });
  assert.deepEqual(rules(fs), ["plurals:files"]); // Polish few and many, in one finding
  assert.match(fs[0].message, /"few" \(2, 3, 4…\) and "many" \(0, 5, 6…\) forms/);
});

test("printf: types, order and numbering", () => {
  const fs = run({
    "res/values/strings.xml": `<resources>
      <string name="a">%1$s has %2$d files</string>
      <string name="b">%s of %d</string>
      <string name="c">%1$s of %2$s</string>
      <plurals name="p"><item quantity="one">One file in %2$s</item><item quantity="other">%1$d files in %2$s</item></plurals>
    </resources>`,
    "res/values-de/strings.xml": `<resources>
      <string name="a">%1$s hat %2$s Dateien</string>
      <string name="b">%d von %s</string>
      <string name="c">%s von %s</string>
      <plurals name="p"><item quantity="one">Eine Datei in %2$s</item><item quantity="other">%1$d Dateien in %2$s</item></plurals>
    </resources>`,
  });
  assert.deepEqual(fs.map((f) => [f.id, f.severity]).sort(), [["a", "error"], ["b", "error"], ["c", "warning"]]);
  assert.match(fs.find((f) => f.id === "b")!.message, /different order/);
});

test("unnumbered printf: leaving out the count shifts what follows", () => {
  const fs = run({
    "res/values/strings.xml": `<resources><plurals name="p"><item quantity="one">%d file in %s</item><item quantity="other">%d files in %s</item></plurals></resources>`,
    "res/values-en-rGB/strings.xml": `<resources><plurals name="p"><item quantity="one">One file in %s</item><item quantity="other">%d files in %s</item></plurals></resources>`,
  });
  assert.equal(fs.length, 1);
  assert.match(fs[0].message, /wrong values/);
});

test("gettext: a wrong header is reported once, entries that follow CLDR are not", () => {
  const po = (header: string, forms: string[]) => [
    'msgid ""', 'msgstr ""', '"Language: pl\\n"', `"Plural-Forms: ${header}\\n"`, "",
    "#, python-format", 'msgid "%(n)d file"', 'msgid_plural "%(n)d files"', ...forms.map((f, i) => `msgstr[${i}] "${f}"`), "",
  ].join("\n");
  const wrong = run({ "po/pl.po": po("nplurals=2; plural=(n != 1);", ["%(n)d plik", "%(n)d pliki", "%(n)d plików"]) });
  assert.deepEqual(wrong.map((f) => [f.rule, f.severity]), [["plural-forms", "error"]]);
  assert.match(wrong[0].message, /1 plural entry has a different number of forms/);
  const right = run({ "po/pl.po": po("nplurals=3; plural=(n==1 ? 0 : n%10>=2 && n%10<=4 && (n%100<10 || n%100>=20) ? 1 : 2);", ["%(n)d plik", "pliki", "%(n)d plików"]) });
  assert.deepEqual(right.map((f) => f.rule), ["plural-count"]); // form [1] is 2, 3, 4, 22...
});

test("missing and extra keys, empty and untranslated text", () => {
  const fs = run({
    "en.yml": 'en:\n  a: "Save changes now"\n  b: "Cancel"\n  c: "Delete"\n  d: "Open the file"',
    "de.yml": 'de:\n  a: "Save changes now"\n  b: ""\n  old: "Alt"\n  d: "Öffne die Datei"',
    "ru.yml": 'ru:\n  a: "Save changes now"\n  b: "Отмена"\n  c: "Удалить"\n  d: "Открыть файл"',
  });
  assert.deepEqual(fs.map((f) => `${f.locale}:${f.rule}:${f.severity}`).sort(), [
    "de:empty:error", "de:extra:warning", "de:missing:warning", "de:untranslated:warning", "ru:untranslated:error",
  ]);
});

test("glossary, terminology and length", () => {
  const fs = run({
    "en.json": JSON.stringify({ a: "Open Acme", b: "Create a workspace", c: "Sign out" }),
    "de.json": JSON.stringify({ a: "Akme öffnen", b: "Einen Raum erstellen", c: "Vom Konto abmelden und alle Sitzungen beenden" }),
  }, { keep: [{ term: "Acme" }], terms: { de: { workspace: ["Arbeitsbereich"] } }, maxLength: { c: 20 } });
  assert.deepEqual(fs.map((f) => `${f.id}:${f.rule}:${f.severity}`).sort(), ["a:glossary:error", "b:terminology:warning", "c:length:error"]);
});

test("rule levels from the config", () => {
  const files = { "en.json": '{"a": "Hi"}', "de.json": "{}" };
  assert.equal(run(files).length, 1);
  assert.equal(run(files, { rules: { missing: "off" } }).length, 0);
  assert.equal(run(files, { rules: { missing: "error" } })[0].severity, "error");
});
