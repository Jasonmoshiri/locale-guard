import assert from "node:assert/strict";
import { test } from "node:test";
import { readAndroid, unescapeAndroid } from "../src/formats/android.ts";
import { parseStrings, readStringsdict } from "../src/formats/apple.ts";
import { readJson, readXcstrings } from "../src/formats/json.ts";
import { readPo } from "../src/formats/po.ts";
import { readXliff } from "../src/formats/xliff.ts";
import { parseYaml, readYaml } from "../src/formats/yaml.ts";
import { decode, locate } from "../src/load.ts";

test("JSON: nested keys, lines, duplicates and ARB metadata", () => {
  const cat = readJson("fa.json", '{\n  "a": {\n    "b": "x",\n    "b": "y"\n  },\n  "c": "z"\n}', "fa");
  assert.deepEqual(cat.units.map((u) => [u.id, u.text, u.line]), [["a.b", "y", 4], ["c", "z", 6]]);
  assert.equal(cat.problems[0].rule, "duplicate-key");
  const arb = readJson("app_fa.arb", '{"@@locale": "fa", "hi": "سلام", "@hi": {"description": "x"}}', "");
  assert.equal(arb.locale, "fa");
  assert.deepEqual(arb.units.map((u) => u.id), ["hi"]);
  assert.equal(readJson("x.json", '{"a": "b",}', "en").problems[0].rule, "syntax");
});

test("YAML: Rails root key, quoting, block scalars, plural maps", () => {
  const cat = readYaml("fa.yml", [
    "fa:",
    "  title: \"Hi \"",
    "  single: 'it''s'",
    "  plain: just text",
    "  block: |",
    "    line one",
    "    line two",
    "  folded: >",
    "    a",
    "    b",
    "  files:",
    "    one: \"%{count} file\"",
    "    other: \"%{count} files\"",
  ].join("\n"), "", (s) => (s === "fa" ? "fa" : undefined));
  assert.equal(cat.locale, "fa");
  const by = Object.fromEntries(cat.units.map((u) => [u.id, u.text ?? u.forms]));
  assert.equal(by.title, "Hi ");
  assert.equal(by.single, "it's");
  assert.equal(by.plain, "just text");
  assert.equal(by.block, "line one\nline two\n");
  assert.equal(by.folded, "a b\n");
  assert.deepEqual(by.files, { one: "%{count} file", other: "%{count} files" });
  assert.throws(() => parseYaml("a: *ref"), /alias/i);
});

test("PO: header, plurals, contexts, fuzzy and multi-line strings", () => {
  const cat = readPo("ru.po", [
    'msgid ""', 'msgstr ""', '"Language: ru\\n"',
    '"Plural-Forms: nplurals=3; plural=(n%10==1 && n%100!=11 ? 0 : n%10>=2 && n%10<=4 && (n%100<10 || n%100>=20) ? 1 : 2);\\n"', "",
    "#, fuzzy, python-format", 'msgctxt "menu"', 'msgid "Open"', 'msgstr ""', '"Откр"', '"ыть"', "",
    'msgid "%(n)d file"', 'msgid_plural "%(n)d files"', 'msgstr[0] "%(n)d файл"', 'msgstr[1] "%(n)d файла"', 'msgstr[2] "%(n)d файлов"', "",
    '#~ msgid "old"', '#~ msgstr "старый"',
  ].join("\n"), "");
  assert.equal(cat.locale, "ru");
  assert.equal(cat.pluralForms?.nplurals, 3);
  assert.equal(cat.units.length, 2);
  assert.equal(cat.units[0].id, "menu\u0004Open");
  assert.equal(cat.units[0].text, "Открыть");
  assert.ok(cat.units[0].flags?.includes("fuzzy"));
  assert.deepEqual(cat.units[1].forms, { 0: "%(n)d файл", 1: "%(n)d файла", 2: "%(n)d файлов" });
  assert.deepEqual(cat.units[1].sourceForms, { one: "%(n)d file", other: "%(n)d files" });
});

test("XLIFF 1.2 and 2.0: inline codes, widths and states", () => {
  const [one] = readXliff("fa.xlf", `<xliff version="1.2"><file source-language="en" target-language="fa"><body>
    <trans-unit id="a" maxwidth="10" size-unit="char"><source>Press <g id="b">Save</g></source><target>روی <g id="b">ذخیره</g> بزنید</target></trans-unit>
    <trans-unit id="b"><source>New</source><target state="needs-translation">New</target></trans-unit>
    <trans-unit id="c" translate="no"><source>Acme</source></trans-unit>
    </body></file></xliff>`, "");
  assert.equal(one.locale, "fa");
  assert.deepEqual(one.units.map((u) => [u.id, u.text, u.maxWidth]), [["a", 'روی <g id="b">ذخیره</g> بزنید', 10], ["b", "New", undefined]]);
  assert.deepEqual(one.units[1].flags, ["untranslated-state"]);
  const [two] = readXliff("ar.xlf", `<xliff version="2.0" srcLang="en" trgLang="ar"><file id="f"><unit id="u"><segment><source>Hi <ph id="1"/></source><target>مرحبا <ph id="1"/></target></segment></unit></file></xliff>`, "");
  assert.deepEqual(two.units.map((u) => [u.id, u.source, u.text]), [["u", 'Hi <ph id="1"/>', 'مرحبا <ph id="1"/>']]);
});

test("Android: escaping like the resource compiler", () => {
  assert.equal(unescapeAndroid("It\\'s  a   test").text, "It's a test");
  assert.equal(unescapeAndroid('"  keep  spaces "').text, "  keep  spaces ");
  assert.equal(unescapeAndroid("Line\\nbreak \\u0041").text, "Line\nbreak A");
  assert.deepEqual(unescapeAndroid("It's").problems.map((p) => p.severity), ["error"]);
  assert.deepEqual(unescapeAndroid('"It\'s fine"').problems, []);
  const cat = readAndroid("values-fr/strings.xml", `<resources>
    <string name="a">L\\'été</string>
    <string name="b" translatable="false">Acme</string>
    <string name="c">@string/a</string>
    <plurals name="p"><item quantity="one">%d fichier</item><item quantity="other">%d fichiers</item></plurals>
    <string-array name="arr"><item>Un</item><item>Deux</item></string-array>
    <string name="a">dupe</string>
  </resources>`, "fr");
  assert.deepEqual(cat.units.map((u) => u.id), ["a", "c", "p", "arr.0", "arr.1", "a"]);
  assert.deepEqual(cat.units[2].forms, { one: "%d fichier", other: "%d fichiers" });
  assert.deepEqual(cat.problems.map((p) => p.rule).sort(), ["android-escape", "duplicate-key"]);
});

test("Apple .strings, .stringsdict and String Catalogs", () => {
  const entries = parseStrings('/* c */\n"a" = "x \\"q\\" \\U00e9";\n// note\nb = "y";\n');
  assert.deepEqual(entries.map((e) => [e.key, e.value, e.line]), [["a", 'x "q" é', 2], ["b", "y", 4]]);
  assert.throws(() => parseStrings('"a" = "x"\n"b" = "y";'), /semicolon/);
  const dict = readStringsdict("ru.stringsdict", `<plist><dict><key>files</key><dict>
    <key>NSStringLocalizedFormatKey</key><string>%#@n@</string>
    <key>n</key><dict><key>NSStringFormatSpecTypeKey</key><string>NSStringPluralRuleType</string>
    <key>NSStringFormatValueTypeKey</key><string>d</string><key>one</key><string>%d файл</string><key>other</key><string>%d файла</string></dict>
    </dict></dict></plist>`, "ru");
  assert.deepEqual(dict.units[0].forms, { "n.one": "%d файл", "n.other": "%d файла" });
  const cats = readXcstrings("L.xcstrings", JSON.stringify({ sourceLanguage: "en", strings: {
    hi: { localizations: { en: { stringUnit: { value: "Hi %@" } }, fa: { stringUnit: { value: "سلام %@" } } } },
    n: { localizations: { fa: { variations: { plural: { one: { stringUnit: { value: "%lld فایل" } }, other: { stringUnit: { value: "%lld فایل" } } } } } } },
    skip: { shouldTranslate: false, localizations: { fa: { stringUnit: { value: "x" } } } },
  } }));
  assert.deepEqual(cats.map((c) => c.locale), ["fa"]);
  assert.deepEqual(cats[0].units.map((u) => [u.id, u.source, u.text]), [["hi", "Hi %@", "سلام %@"], ["n", "n", undefined]]);
});

test("UTF-16 files with a byte-order mark", () => {
  const bytes = new Uint8Array([0xff, 0xfe, ...[...'"a" = "é";'].flatMap((c) => [c.charCodeAt(0), 0])]);
  assert.equal(decode(bytes), '"a" = "é";');
});

test("the locale comes from the path", () => {
  assert.deepEqual(locate("res/values-pt-rBR/strings.xml"), { locale: "pt-BR", family: "res/values{-locale}/strings.xml", isDefault: false });
  assert.equal(locate("res/values/strings.xml").isDefault, true);
  assert.equal(locate("res/values-b+sr+Latn/strings.xml").locale, "sr-Latn");
  assert.equal(locate("ios/zh-Hans.lproj/Localizable.strings").locale, "zh-Hans");
  assert.equal(locate("ios/Base.lproj/Main.strings").isDefault, true);
  assert.equal(locate("locales/fa/common.json").locale, "fa");
  assert.equal(locate("locales/fa/common.json").family, "locales/{locale}/common.json");
  assert.equal(locate("i18n/messages.pt_BR.json").locale, "pt-BR");
  assert.equal(locate("config/locales/he.yml").locale, "he");
  assert.equal(locate("lib/l10n/app_fa.arb").locale, "fa");
  assert.equal(locate("po/fa/LC_MESSAGES/app.po").locale, "fa");
  assert.equal(locate("src/api/strings.json").locale, undefined);
  assert.equal(locate("package.json").locale, undefined);
});
