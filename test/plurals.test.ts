import assert from "node:assert/strict";
import { test } from "node:test";
import { categories, checkForms, comparePluralForms, gettextIntegers, parsePluralForms, singleNumber } from "../src/plurals.ts";

test("CLDR categories come from Node's ICU", () => {
  assert.deepEqual(categories("en"), ["one", "other"]);
  assert.deepEqual(categories("ru"), ["one", "few", "many", "other"]);
  assert.deepEqual(categories("ar"), ["zero", "one", "two", "few", "many", "other"]);
  assert.deepEqual(categories("he"), ["one", "two", "other"]);
  assert.deepEqual(categories("ja"), ["other"]);
  assert.deepEqual(categories("en", true), ["one", "two", "few", "other"]);
});

test("missing everyday forms are errors, rare ones are their own rule", () => {
  const ru = checkForms(["one", "other"], "ru");
  assert.deepEqual(ru.map((p) => [p.rule, p.category]), [["plurals", "few,many"]]);
  assert.equal(ru[0].message, 'Russian needs the "few" (2, 3, 4…) and "many" (0, 5, 6…) forms; without them those numbers get the "other" wording');
  const fr = checkForms(["one", "other"], "fr");
  assert.deepEqual(fr.map((p) => [p.rule, p.category]), [["plural-rare", "many"]]);
  assert.deepEqual(checkForms(["one"], "de").map((p) => p.category), ["other"]);
});

test("exact keys cover categories of single numbers", () => {
  assert.deepEqual(checkForms(["=0", "=1", "=2", "few", "many", "other"], "ar"), []);
  assert.deepEqual(checkForms(["=1", "other"], "en"), []);
  // Russian "one" is 1, 21, 31...: =1 doesn't cover it.
  assert.equal(checkForms(["=1", "few", "many", "other"], "ru")[0].category, "one");
});

test("unused and invalid categories", () => {
  assert.deepEqual(checkForms(["one", "other"], "ja").map((p) => p.rule), ["plural-unused"]);
  assert.deepEqual(checkForms(["zero", "one", "other"], "en", false, ["zero"]), []);
  assert.deepEqual(checkForms(["one", "several", "other"], "en").map((p) => p.rule), ["plurals"]);
});

test("which forms may leave the number out", () => {
  assert.equal(singleNumber("en", "one"), true);
  assert.equal(singleNumber("he", "two"), true);
  assert.equal(singleNumber("ru", "one"), false); // 1, 21, 31...
  assert.equal(singleNumber("fr", "one"), false); // 0 and 1
  assert.equal(singleNumber("ar", "=5"), true);
});

test("gettext expressions evaluate like C", () => {
  const { fn, nplurals } = parsePluralForms("nplurals=3; plural=(n%10==1 && n%100!=11 ? 0 : n%10>=2 && n%10<=4 && (n%100<10 || n%100>=20) ? 1 : 2);");
  assert.equal(nplurals, 3);
  assert.deepEqual([1, 2, 5, 11, 21, 22, 25, 111, 112].map(fn), [0, 1, 2, 2, 0, 1, 2, 2, 2]);
  assert.equal(parsePluralForms("nplurals=2; plural=n != 1;").fn(0), 1);
  assert.equal(parsePluralForms("nplurals=1; plural=0;").fn(7), 0);
  assert.throws(() => parsePluralForms("nplurals=2; plural=(n != 1;"), /expected "\)"/);
  assert.throws(() => parsePluralForms("plural=(n != 1);"), /nplurals/);
});

test("gettext headers against CLDR", () => {
  const cmp = (h: string, l: string) => { const p = parsePluralForms(h); return comparePluralForms(p.fn, p.nplurals, l); };
  assert.deepEqual(cmp("nplurals=3; plural=(n%10==1 && n%100!=11 ? 0 : n%10>=2 && n%10<=4 && (n%100<10 || n%100>=20) ? 1 : 2);", "ru"), []);
  assert.deepEqual(cmp("nplurals=6; plural=(n==0 ? 0 : n==1 ? 1 : n==2 ? 2 : n%100>=3 && n%100<=10 ? 3 : n%100>=11 ? 4 : 5);", "ar"), []);
  assert.deepEqual(cmp("nplurals=2; plural=(n > 1);", "fr"), []);
  // English rules for Polish merge few and many: wrong grammar.
  assert.deepEqual(cmp("nplurals=2; plural=(n != 1);", "pl").map((p) => p.severity), ["error"]);
  // Two forms for Hebrew fold the dual into "other": a style choice.
  assert.deepEqual(cmp("nplurals=2; plural=(n != 1);", "he").map((p) => p.severity), ["warning"]);
  // "n != 1" for French misplaces only 0.
  assert.deepEqual(cmp("nplurals=2; plural=(n != 1);", "fr").map((p) => p.severity), ["warning"]);
  assert.deepEqual(cmp("nplurals=2; plural=(n != 1);", "ru").map((p) => p.severity), ["error"]);
  assert.match(cmp("nplurals=2; plural=(n > 1 ? 2 : 0);", "en")[0].message, /outside 0\.\.1/);
  assert.match(cmp("nplurals=3; plural=(n != 1);", "en")[0].message, /form \[2\] is never chosen/);
});

test("numbers per gettext form", () => {
  const { fn } = parsePluralForms("nplurals=2; plural=(n > 1);");
  assert.deepEqual(gettextIntegers(fn, 0), [0, 1]);
  assert.equal(gettextIntegers(fn, 1).length, 1999);
});
