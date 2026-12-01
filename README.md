# Yazı — Azərbaycan dili üçün şəxsi yazı yoxlayıcısı

Local-first Azerbaijani (Latin script) writing checker: a destination you paste
text into, **not** a browser extension. Single user, no accounts, no telemetry.

> **Status: partially built (steps 1–2 of 9).**
> The core issue model, merger, Unicode/casing layer, and the complete offline
> spelling stack (layers A/B/C) are implemented and tested (60 tests passing).
> The rule engine, web UI, LLM layers, feedback loop, CLI, and optional
> AZLEKS/LanguageTool adapters are **not yet written** — see
> [What is not built yet](#what-is-not-built-yet). This file describes only
> what actually runs today.

---

## What works today

```bash
npm install
npm run build:dict     # downloads the dictionaries, builds dict/az-wordlist.txt
npm test               # 60 tests
```

### Core (`src/core/`)

| File | Purpose |
| --- | --- |
| `unicode.js` | NFC normalisation, **Azerbaijani-locale casing (i→İ, ı→I)**, word tokeniser with offsets, line/column mapping |
| `issue.js` | The one Issue shape every layer returns, with validation |
| `merge.js` | Removes overlaps, ranks errors above suggestions, verifies every span against the text |
| `config.js` | `.env` + `config.json` + defaults; derives the "Local only / LLM on / AZLEKS lookup on" badge |

The Issue shape:

```js
{ start, end, original, suggestions[], replacement, type,
  severity: "error" | "suggestion", explanation_az, source, confidence }
```

Offsets are always re-checked against the text: `mergeIssues(issues, { text })`
drops any issue whose span does not literally contain `original`. An LLM
hallucination cannot underline the wrong word.

### Spelling (`src/spell/`, `src/layers/spelling.js`)

Three layers, as specified:

- **A — offline spelling.** 1.74 M Azerbaijani word forms merged from three
  downloadable sources (see `dict/SOURCES.md`).
- **B — character restoration.** Words typed without special letters
  (`gozel`, `mekteb`, `qizil`) are restored by enumerating the only seven
  ambiguous letters (e/ə, i/ı, o/ö, u/ü, c/ç, s/ş, g/ğ) and matching the
  dictionary exactly — no guessing, no invented words.
- **C — personal dictionary.** `dictionary.txt`, one entry per line, `#`
  comments. Single words *and* multi-word phrases (`Nizami Gəncəvi`) protect
  their spans. Hot-reloaded on every check; append-only via `add()`.

Two deliberate engineering decisions, both measured:

1. **We do not use `nspell` or `nodehun`.** The Azerbaijani `az.dic` ships
   self-referential affix flags (`SFX V1 0 dır/V1 .`); `nspell` recurses until
   the stack overflows, and `nodehun` needs a C++ toolchain on the target
   Windows laptop. `src/spell/hunspell.js` is a bounded, cycle-guarded
   expander (depth ≤ 3, ≤ 400 forms/stem).
2. **The word list is a byte buffer, not a `Set`.** 1.74 M strings in a JS
   `Set` cost ~450 MB RSS; the buffer + `Uint32Array` index costs **132 MB**
   with **2.7 µs** lookups. Measured on the target class of machine.

### False-positive control

Because Azerbaijani is agglutinative, a headword list never contains every
surface form. `src/spell/morphology.js` strips bounded chains of known suffixes
and accepts the word only if a **known stem** remains. This can never invent a
word — it only suppresses flags.

Measured on a 3,150-token Azerbaijani Wikipedia sample:

| | flags | rate |
| --- | --- | --- |
| before morphology + script filter | 109 | 3.46 % |
| **after** | **51** | **1.62 %** |

Guards, all tested: digits/mixed tokens skipped, tokens < 2 letters skipped,
ALL-CAPS acronyms skipped, capitalised unknowns with no confident match treated
as names, foreign script skipped, URLs and e-mails never touched.

### Word-list sources

`npm run build:dict` (also `-- --offline` to rebuild from cached files) writes
`dict/az-wordlist.txt`, `dict/az-wordfreq.tsv` and `dict/SOURCES.md`:

| Source | License |
| --- | --- |
| Mozilla Azerbaijan Hunspell `az` dictionary | MPL-2.0 |
| LocalDoc Azerbaijani spelling dictionary 2021 (HF) | MIT packaging |
| LocalDoc Azerbaijani word frequency (HF) | MIT |

Nothing is scraped; each is a direct, documented download. Generated files are
git-ignored because they are large and reproducible.

---

## What is not built yet

Being explicit, because the repo currently stops at step 2 of 9:

- **3. Rule engine + punctuation rules** — `rules/az-rules.yml`,
  `rules/az-punctuation.yml`, `rules/TODO-verify.md`. Not started.
- **4. Web UI** — no `src/server.js`, no `public/`. Not started.
- **5. LLM layers** — grammar, style, LLM punctuation pass, verifier pass,
  rewrite pane. Not started.
- **6. Feedback loop** — `feedback/*.jsonl`, `scripts/feedback-to-fixtures.mjs`,
  `scripts/eval.mjs`, `tests/fixtures/`. Not started (the `eval` and
  `feedback:to-fixtures` npm scripts therefore do not run yet).
- **7. CLI** — `src/cli.js`, pre-commit hook. Not started.
- **8. AZLEKS lookup + LanguageTool adapter** — not started. The
  `azleks.az/robots.txt` was fetched and read: `User-agent: *` has no
  `Disallow`, and `Crawl-delay: 2` is set for Bingbot/Yandex. Any future
  implementation must honour a 2 s default delay, one request at a time,
  5 lookups per check, a 5 s timeout, and a persistent cache.
- **9. README** — this file; setup instructions for the remaining pieces will
  be added with them.

`src/spell/personal.js` also exports `protectedSpans()` and
`normalizeTryChars()` was written with the rule engine in mind, but nothing
consumes them yet beyond the spelling layer.

---

## Assumptions made

1. **Node.js ≥ 20.11, no native build tools.** Everything is pure JS so the
   Windows 11 setup is `npm install` and nothing else.
2. **The dictionary is a generated artefact, not source.** `dictionary.txt` is
   git-ignored and append-only; generated data never goes into it.
3. **Spelling is the only layer allowed to be an `error`; names may be wrong.**
   A capitalised word we cannot match is assumed to be a name rather than a
   misspelling. This trades recall for precision, which is the right trade for
   a tool that must not cry wolf.
4. **Foreign-script text is out of scope.** Cyrillic/Arabic/CJK words are
   skipped, not flagged.
5. **Offsets are UTF-16 offsets into NFC-normalised text.** `normalizeNfc()`
   returns a map back to the original string when a caller needs it (the CLI
   will).
6. **Layer priority in the merger:** error > suggestion, then spelling >
   grammar > punctuation > style, then confidence, then earlier/longer span.

## Limitations

- Coverage is ~78 % of running text on a Wikipedia sample; rare compounds and
  proper nouns are the gap. `dictionary.txt` is the answer for your own names.
- No inline checking in Gmail, Docs or Slack — this is a paste-in destination
  by design.
- Comma checking is partly judgement; it is not implemented yet, and when it is
  it must default to `suggestion`, never `error`.

## Configuration

Copy `.env.example` to `.env` (git-ignored). With no keys set, the tool is
"Local only" and every non-LLM feature still works.

## License notes

Dictionary data keeps its own licenses (MPL-2.0 / MIT, see
`dict/SOURCES.md`). The code in this repository is not yet licensed.

## Development

```bash
npm test                          # 60 tests, no network
npm run build:dict                # (re)build the word list
npm run build:dict -- --offline   # rebuild from cached downloads
```
