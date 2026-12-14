---
name: translation-check
description: Check translation files with locale-guard after adding or changing user-facing strings or translations (JSON, YAML, gettext PO, XLIFF, Android strings.xml, Apple .strings/.stringsdict/.xcstrings). Use when editing localized text, adding a language, or translating, and above all for right-to-left languages (Persian, Arabic, Hebrew).
---

# Checking translations with locale-guard

## When to run it

After you add or change a source string, add a language, or write or edit a translation. Run it from the repository root:

```console
npx github:Jasonmoshiri/locale-guard --since HEAD
```

`--since HEAD` reports only what your uncommitted change adds. Leave it out to see every problem in the project; pass paths to check only some files. If the project has a `locale-guard.json`, it is read from the working directory.

## Fixing what it reports

- **Errors break the app or show wrong text.** Fix every error you introduced.
- **placeholders, tags, icu-syntax, icu-select:** copy placeholders, tags and ICU keywords from the source exactly. Never translate `{name}`, `%1$s`, `<b>` or a select case such as `female`.
- **plurals, plural-count:** write every form the language needs; `locale-guard plurals <locale>` lists them with example numbers. Keep `#` or the count placeholder in every form that covers more than one number. Russian `one` also covers 21 and 31; Persian and French `one` also covers 0.
- **Right-to-left (fa, ar, he):**
  - If a line starts with a text placeholder or a Latin word, put U+200F (RIGHT-TO-LEFT MARK) first.
  - Store brackets in reading order, `(` first: the display mirrors them.
  - Persian uses ی and ک, not ي and ك, plus ؟ and ، for punctuation. Join می‌ and ‌ها with U+200C (ZERO WIDTH NON-JOINER), not a space.
  - Close every bidi isolate (U+2066–U+2068 with U+2069).
- **Warnings** are judgement calls: fix them, or say why the text is right as it is.

## Don't

- Don't silence a rule in `locale-guard.json` to get a pass. If a rule is wrong for this project, tell the person and let them decide.
- Don't machine-translate to fill in `missing` keys unless asked; report them instead.
- When you can't read a language well enough to judge a warning, say so rather than guessing.
