# locale-guard

[![tests](https://github.com/Jasonmoshiri/locale-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/Jasonmoshiri/locale-guard/actions/workflows/ci.yml)

**A pull-request check for translation files that gets right-to-left languages right.**

Most translation checks compare placeholders and look for missing keys. That catches the crashes. In Persian, Arabic and Hebrew the common bugs are different, and they pass review because the text looks fine in an editor:

- **A line that starts with `{name}`.** Where direction comes from the first strong letter (`dir="auto"`, Android's default), a Latin name turns the whole sentence left to right.
- **Brackets stored in the order they appear on screen.** The display mirrors brackets in right-to-left text, so `)عنوان(` shows inside out.
- **Arabic letters in Persian.** ي and ك instead of ی and ک look almost the same, but search and sorting treat them as different letters. The same happens with Persian letters in Arabic, and with ٤٥٦ against ۴۵۶.
- **A bidi isolate or embedding that's never closed.** Its direction leaks into whatever follows.
- **Plurals that follow English.** Arabic has six plural forms and Russian four. In Persian and French the "one" form also covers 0, and in Russian it covers 21 and 31, so `one {one file}` with no number is wrong for those numbers.

locale-guard checks all of these and the usual things as well:
- placeholders (printf, ICU, Python, Rails, i18next), tags and ICU syntax;
- plural forms against CLDR, including gettext `Plural-Forms` headers;
- the wrong script and look-alike letters;
- brand terms and length.

It reads JSON (ICU, i18next, Flutter ARB), YAML (Rails), gettext PO, XLIFF 1.2 and 2.0, Android `strings.xml`, and Apple `.strings`, `.stringsdict` and `.xcstrings`.

Node 22.18 or newer. No dependencies: plural rules come from the ICU data built into Node, and the TypeScript source runs on Node directly.

## What it reports

This is a small made-up app in [examples/demo](examples/demo), with English as the source and four translations. The output is real and unedited:

```console
$ cd examples/demo && npx github:Jasonmoshiri/locale-guard
locales/ar.json
     4  error    plurals           [ar] "inbox.unread": {count, plural}: Arabic needs the "zero" (0), "two" (2), "few" (3, 4, 5…) and "many" (11, 12, 13…) forms; without them those numbers get the "other" wording

locales/fa.json
     3  error    arabic-letters    [fa] "inbox.title": ي (Arabic yeh, U+064A): Persian uses ی (U+06CC); search and sorting treat them as different letters
     4  error    plural-count      [fa] "inbox.unread": the "one" case of {count} has no #, but in Persian it covers 0, 1; they would all read the same
     6  warning  rtl-first-strong  [fa] "share": starts with {name}; where direction comes from the first strong letter (dir="auto", Android's default) a Latin value turns the whole line left to right. Start it with U+200F (RIGHT-TO-LEFT MARK) or reword
     7  error    brackets          [fa] "search": reversed brackets ")…(": right-to-left display mirrors brackets itself, so store "(" first; as written they show inside out
     8  warning  rtl-punctuation   [fa] "save": Latin "?" after Arabic-script text; use ؟ (U+061F)
     9  error    glossary          [fa] "welcome": "Acme" must stay as is; the translation changes it

locales/he.json
     9  error    bidi-controls     [he] "welcome": unbalanced bidi controls (opened: RLI; closed: none); the direction leaks into the text that follows

locales/ru.json
     6  error    placeholders      [ru] "share": has {flie} where the source has {file}

7 errors, 2 warnings in 5 files
```

In GitHub Actions the same findings appear as annotations on the changed lines. A Markdown summary goes to the job page.

## Try it

```console
npx github:Jasonmoshiri/locale-guard                      # scan the current folder
npx github:Jasonmoshiri/locale-guard locales/ res/        # or some folders and files
npx github:Jasonmoshiri/locale-guard --since main         # only problems added since main
npx github:Jasonmoshiri/locale-guard plurals ar pl fa     # which plural forms a language needs
npx github:Jasonmoshiri/locale-guard rules                # every rule, one line each
```

Folders are scanned for translation files, skipping `node_modules`, build output and hidden folders. Each file's locale comes from its path, and the file is then paired with the source-language file of its family:

| Layout | Example | Source file |
|---|---|---|
| file named after the locale | `locales/fa.json`, `messages.pt_BR.json`, `config/locales/he.yml` | `locales/en.json` |
| folder named after the locale | `locales/fa/common.json`, `po/fa/LC_MESSAGES/app.po` | `locales/en/common.json` |
| Android | `res/values-fa/strings.xml`, `values-b+sr+Latn/` | `res/values/strings.xml` |
| Apple | `fa.lproj/Localizable.strings`, `.stringsdict` | `Base.lproj` or `en.lproj` |
| source inside the file | gettext `.po` (msgid), XLIFF, `.xcstrings` | the same file |

A gettext file's `Language` header, an XLIFF file's `target-language` and a Rails file's top-level key take precedence over the path. The exit code is 1 when there are errors (change it with `--fail-on warning|never`) and 2 on usage errors.

## Configuration

Optional, in `locale-guard.json`:

```json
{
  "sourceLocale": "en",
  "files": ["src/locales", "android/app/src/main/res"],
  "keep": ["Acme", { "term": "Acme Cloud", "allow": { "fa": ["آکمه کلاود"] } }],
  "terms": { "de": { "workspace": "Arbeitsbereich" } },
  "maxLength": { "nav.signOut": 20 },
  "length": { "ratio": 2.5, "slack": 20 },
  "allowSame": ["app.name"],
  "rules": { "missing": "error", "rtl-first-strong": "off" }
}
```

- `keep`: terms that must appear unchanged, such as brands. A term may list accepted spellings per language.
- `terms`: approved translations per language.
- `maxLength`: hard limits by key. XLIFF `maxwidth` is read from the file.
- `length`: when to warn that a translation is far longer than its source.
- `allowSame`: keys that may equal the source.
- `rules`: set any rule to `error`, `warning` or `off`. `--rule name=level` does the same on the command line.

## The rules

| Group | Rules |
|---|---|
| Files | `syntax`, `duplicate-key`, `android-escape` (bare apostrophes, a leading `@` or `?`), `locale` |
| Coverage | `missing`, `extra`, `empty`, `untranslated` (the source text left in, or marked so), `fuzzy` |
| Structure | `placeholders` (dropped, added, renamed, retyped, reordered), `tags`, `icu-syntax`, `icu-select` (cases that differ from the source's, such as a translated `female`) |
| Plurals | `plurals` (forms CLDR says the language needs), `plural-count` (a form without the number that covers many numbers), `plural-unused`, `plural-forms` (gettext headers and form counts), `plural-rare` (off by default: French "many" is only for millions) |
| Writing systems | `script` (text in another language's letters), `mixed-script` (Latin, Cyrillic and Greek look-alikes in one word) |
| Right-to-left | `bidi-controls`, `rtl-first-strong`, `brackets`, `arabic-letters`, `digits`, `rtl-punctuation`, `persian-zwnj` |
| Content | `glossary`, `terminology`, `length`, `whitespace` |

Plural rules come from `Intl.PluralRules`, so they follow the CLDR version in your Node. A form counts as required when whole numbers a screen is likely to show use it: every number from 0 to 2,000, plus 10,000, 25,000, 100,000 and 999,999. A gettext `Plural-Forms` expression is evaluated for 0 to 2000 and compared with CLDR:
- Folding a one-number form is a warning, such as Hebrew's dual into "other".
- Merging large groups is an error, such as Polish "few" with "many".

## In GitHub Actions

```yaml
on: pull_request
permissions:
  contents: read
jobs:
  translations:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0        # so only problems the pull request adds are reported
      - uses: Jasonmoshiri/locale-guard@main   # pin to a commit for real use
```

On pull requests the action compares with the base branch, so a project with old problems can adopt it without fixing everything first. Set `since: none` to check everything. Other inputs are `paths`, `config`, `fail-on` and `working-directory`; the outputs are `errors` and `warnings`.

## Results

The [benchmark](bench/) builds a made-up notes app:
- **Messages:** 30 in English, translated into 12 languages: de, fr, es, pt-BR, ru, pl, ja, zh-CN, ko, ar, he and fa.
- **Formats:** each written out in all 9 formats the tool reads, which gives 115 files.
- **Clean files:** the translations are meant to be correct, so any finding on them counts as a false alarm.

It then plants one mistake at a time from 25 kinds, about 30 of each spread across formats and languages, and re-checks. A plant counts as caught only when the expected rule fires for that language.

| Seed | Plants per kind | Caught | False alarms on the 115 clean files |
|---|---:|---:|---:|
| 2026 (the published run) | 30 | 681 of 681 | 0 |
| 7 | 60 | 1278 of 1278 | 0 |
| 99 | 60 | 1277 of 1278 | 0 |

The full tables, by kind, format and language, are in [docs/results.md](docs/results.md).

Read those numbers with two caveats:
- **I wrote both the mistakes and the checks.** The benchmark doubled as a development test:
  - Its first run caught 643 of 681 (94%) and found real bugs, which are now fixed:
    - a crash on gettext entries with a missing form;
    - YAML dropping trailing spaces inside quotes;
    - no whitespace check on plural forms;
    - « » reversed around a placeholder;
    - Persian suffixes the non-joiner check didn't know.
  - The other seeds then found two more gaps, also fixed:
    - a pasted Russian line passed in a French file because "Pro" supplied Latin letters;
    - a one-letter Korean word in a Japanese file was never judged.
  - So the table shows what the checks cover, not how they'd do on mistakes nobody anticipated.
- **The translations are mine,** written for this benchmark rather than by professional translators.

The one miss with seed 99 is real and can't be fixed: German "Version" pasted into the Russian file is identical to the English source, so it looks like an untranslated one-word string. locale-guard leaves those alone on purpose, because words like "OK" and "Email" are often kept.

## What it doesn't catch

- **Meaning.** A fluent but wrong translation passes. So does a correct word in the wrong grammatical case, beyond plural forms.
- **Two text placeholders swapped without numbers.** `%@ of %@` holds no clue that the values should change places. When the source numbers its placeholders and the translation drops the numbers, locale-guard warns.
- **Persian spacing beyond the common patterns.** It knows the prefixes می and نمی, suffixes like ها, تر and سازی, and endings after a final ه. It doesn't know every compound.
- **What a runtime does with the text.** It checks the files, not your rendering code. Whether a placeholder value is itself right-to-left is up to you.

## Related tools

- Weblate has a broad set of quality checks that run inside its translation platform.
- Asana's [Locheck](https://github.com/Asana/locheck) checks Apple and Android string files.
- [ilib-lint](https://www.npmjs.com/package/ilib-lint) is a pluggable linter from the iLib project.
- LocaleLint, LocaleCI, i18nlint and @shipi18n/cli are command-line checks for message files.

If one of those already fits your stack, use it. locale-guard is for teams that ship right-to-left languages and want those rules, plus CLDR plurals and gettext headers, as one check across formats.

## Development

```console
npm test                 # unit tests, end-to-end checks and the CLI, including --since on a temporary git repository
npm run bench            # the benchmark; rewrites docs/results.md
npm run typecheck        # needs typescript and @types/node installed (CI installs them for this step only)
```

The source is plain TypeScript that Node runs by stripping the types. Two steps turn it into a package:
- `npm pack` and installs from git run `scripts/build.js`.
- That script uses Node's own type stripper to write `dist/`, because Node won't strip types inside `node_modules`.

An [Agent Skill](skills/translation-check/SKILL.md) is included, so a coding agent that edits translations can run the check and fix what it finds.

## How it's built

I ship software by directing AI coding agents and owning its correctness. locale-guard was built with Claude Code. Its benchmark plants each kind of mistake across every format and reports what it misses, and the bugs the benchmark found in the tool itself are listed above.

## License

MIT
