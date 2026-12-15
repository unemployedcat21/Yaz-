# Yazı — Azərbaycan dili üçün şəxsi yazı yoxlayıcısı

Local-first Azerbaijani (Latin script) writing checker: a destination you paste
text into, **not** a browser extension. Single user, no accounts, no telemetry.

> **Status: partially built (steps 1–4 of 9, plus the AZLEKS half of 8).**
> The core issue model, merger, Unicode/casing layer, the complete offline
> spelling stack (layers A/B/C), the strict punctuation rule layer, a
> deterministic style/clarity layer, a Grammarly-style live editor, and a
> background AZLEKS lookup are implemented and tested
> (119 tests passing). The UI is now also an installable PWA (Windows +
> Android first, see [Platforms](#platforms-windows--android-first)), with
> an Android debug APK built by GitHub Actions. The LLM layers, feedback
> loop, CLI, and LanguageTool adapter are **not yet written** — see
> [What is not built yet](#what-is-not-built-yet). This file describes only
> what actually runs today.

---

## What works today

```bash
npm install
npm run build:dict     # downloads the dictionaries, builds dict/az-wordlist.txt
npm test               # 119 tests
npm start              # web UI at http://127.0.0.1:7317 (build:web runs first)
```

Without `build:dict` the server still runs on the bundled 600-word core list
and says so in the UI; spelling coverage is then very limited.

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

### Punctuation rules (`src/layers/rules.js`, step 3)

Strict and deterministic — no dictionary, no network, no guessing:

- space before punctuation, missing space after punctuation, double spaces,
  repeated punctuation (a legit `...` ellipsis is preserved)
- sentence-start capitalisation with Azerbaijani casing (`i→İ`, `ı→I`);
  decimals, initials and abbreviations are not sentence boundaries
- comma placement (before `amma`/`lakin`/`çünki`…, after openers like
  `məsələn`) and the missing final period are **suggestions, never errors**

Each rule can be toggled via `RULES_*` env vars (see `src/core/config.js`).

### Style + clarity (`src/layers/style.js`)

Deterministic v1 of the "make it sound better" layer — **suggestion-only,
never auto-applied**, and the placeholder seam for a future LLM style
layer (same Issue shape, types `style`/`clarity`, so the editor needs no
changes when that arrives):

- **blue (style):** repeated word (`çox çox` → `çox`; legit reduplication
  like `yavaş yavaş`, `bir bir` is not flagged) and a short list of
  confident wordiness patterns (`səbəbindən dolayı` → `səbəbindən`,
  `nəticə olaraq` → `nəticədə`, …)
- **purple (clarity):** very long sentences (> 32 words by default) get a
  "consider splitting" warning with no auto-fix; the purple span wraps the
  whole sentence and coexists with the small fixes inside it

Toggles: `STYLE_*` env vars (see `.env.example`).

### Web UI (`src/server.js`, `public/`, step 4)

A Grammarly-style live editor, vanilla HTML/CSS/JS, no external assets —
light enough for a low-end laptop:

- **Live underlines as you type** (check runs ~750 ms after typing stops;
  a manual **Yenidən yoxla** button remains). Technique: a
  transparent-text `<textarea>` over a highlight backdrop with identical
  font metrics — the textarea owns typing/caret/selection (stable on
  Android), the backdrop only paints wavy underlines, so re-rendering
  highlights can never move the caret. Paste is forced to plain text.
- **Colours:** red = spelling, yellow = punctuation/grammar, blue = style,
  purple = clarity, with an on-page legend.
- **Floating bubble** (bottom-right) with an issue-count badge; it opens a
  panel grouping issues by colour, with next/prev navigation and
  accept-all for safe errors only (style/clarity are never auto-applied).
- **Click an underlined word** for a popover: original → replacement,
  Azerbaijani explanation, **Düzəlt** / **Rədd et** (ignore hides that one
  instance), alternative suggestions when they exist. Esc closes it.
- **Grandpa mode** («Böyük hərflər» toggle, persisted): bigger font, only
  red + yellow shown, simpler panel.
- Autosave to `localStorage`. `POST /api/check` is the instant local
  result; `POST /api/enrich` is a separate background call (below) and
  stale replies are discarded when the text changed meanwhile.
  `npm run build:web` (automatic on `npm start`) generates the PWA icons
  and the on-device client checker — generated files only, nothing binary
  is committed. Pure editor logic (segments, offset shifting, ignore keys,
  grouping) lives in `public/editor-core.js` and is unit-tested in Node.

### AZLEKS lookup (`src/enrich/`, half of step 8)

The local check **never waits for the network**. After the instant result
renders, unknown words the local layer could not fix (max 5 per check) are
sent to AZLEKS in the background and the list updates when it answers:

- persistent cache (`dict/azleks-cache.json`) — repeat words are instant
  and offline; identical concurrent lookups dedupe to one request
- one request at a time, ≥ 2 s apart (robots.txt crawl-delay), 5 s timeout;
  any failure silently keeps the local result
- verified live 2026-12-14: `GET https://azleks.az/dictionary?search=<word>`
  lists headwords as `h3.bash-soz`; a misspelling returns near headwords
- the UI toggle turns it off per check; `AZLEKS_LOOKUP=false` disables it
  server-side. It sits behind the provider interface in `src/enrich/enrich.js`,
  so a future lightweight local model can replace it without touching the
  check pipeline.

### Platforms: Windows + Android first

One codebase, no Electron, no native build tools on the laptop.
**Spelling now works fully offline on-device**: `build:web` generates a
compact front-coded dictionary (`public/dict/az-compact.txt`, generated,
gitignored) from the committed frequency list + core words, plus the
83,829 orfoqrafiya 2021 headwords (LocalDoc dataset, MIT packaging; CI
downloads it, a local build uses the cache or warns and falls back to
committed data). With headwords that is ~151k forms in ~0.9 MB
(~0.36 MB gzipped); without them ~80k forms in ~0.45 MB. The shell
lazy-loads it once, the service worker caches it, and the same spelling
layer as the server runs against it — character restoration (including
`sh`/`ch`/`gh` digraph typing), frequency-ranked edit-distance
suggestions, morphology rescue, name protection, and a personal
dictionary in `localStorage` (popover → «Lüğətə əlavə et»). The honest
limit vs the server: the compact list is ~151k forms, not the full
1.74M-form wordlist, so rare inflected forms the server knows may be
flagged on-device (morphology rescue and the personal dictionary cover
most of that gap). **Only AZLEKS still needs the server/network**, and
the UI says so; if the dictionary asset ever fails to load, the check
degrades to punctuation + style and says that instead.

**Windows (the target laptop).** Two ways, both free:
1. Local server: `npm install`, `npm run build:dict` once, `npm start`,
   open `http://127.0.0.1:7317` — full check.
2. Install as an app: in Edge or Chrome, use the install icon in the
   address bar (or ⋯/⋮ menu → Apps → *Install this site as an app*), or
   the **Quraşdır** button in the UI when the browser offers it. The PWA
   opens in its own window, caches the shell + compact dictionary for
   offline opening, and falls back to the full on-device check
   (spelling + punctuation + style) when the server is not running. Note: browsers only offer PWA install from `localhost` or
   HTTPS, so install it while the local server is up.

**Android.** `.github/workflows/android.yml` builds a **debug APK** in
GitHub Actions (manual dispatch, or pushes touching the UI/engine):
installs deps, runs tests, `build:web`, generates the Capacitor Android
project fresh (never committed), installs the Yazı launcher icons, runs
`gradlew assembleDebug`, and uploads `yazi-debug-apk` as a workflow
artifact. Download the artifact, unzip it, and sideload the
`app-debug.apk` inside (Android will ask to allow installs from that
source). This is a debug-signed sideload build, **not** a Play Store
release — that needs a private release keystore and a paid developer
account. Debug builds are signed with one stable throwaway debug key
(`android-native/debug.keystore.b64`, see `android-native/README.md`)
and `versionCode` grows with every CI run, so newer APKs install over
older ones.

**Quraşdırma (Android):** Actions səhifəsindən `yazi-debug-apk`
artifact-ini endirin, zip-i açın və içindəki `app-debug.apk`-nı
quraşdırın. Stabil imzalı ilk build-dən əvvəl köhnə Yazı-nı **bir dəfə
silin** (köhnə build-lər hər dəfə fərqli açarla imzalanırdı, ona görə
üstünə quraşdırılmırdı — «App not installed» xətası bundan idi). Ondan
sonra yeni build-lər köhnənin üstünə normal quraşdırılır, silmək lazım
deyil. The APK bundles the same
web UI plus the compact dictionary; with no server reachable it does
the full on-device check (spelling + punctuation + style) and autosaves
locally — no server needed for spelling anymore. Android Chrome can also install the PWA directly (⋮ →
*Install app*), same offline behaviour.

**Mac / iOS / others, later.** The PWA already installs on macOS
(Chrome/Edge) and iOS (Safari → Share → *Add to Home Screen*) with the
same offline shell; they are simply not the current focus. A native iOS
app is blocked by Apple's $99/year developer fee (zero-budget rule), so
iOS stays PWA until that changes. No Tauri/Electron desktop build is
planned unless the PWA proves limiting.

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

## Başqa proqramlarda bubble (Android)

WhatsApp, Telegram və başqa proqramlarda yazarkən Yazı dairəsi çıxır,
səhvlərin sayını göstərir, toxunanda təkliflər paneli açılır və
«Düzəlt» düyməsi mətni yerində düzəldir. Yoxlama tamamilə telefonda
aparılır (eyni kompakt lüğət, server/internet yoxdur): mətn heç yerə
göndərilmir, yadda saxlanılmır, parol sahələri oxunmur. Yalnız fokusda
olan yazı sahəsi oxunur.

Quraşdırma (bir dəfə, app-ın içindəki «Başqa proqramlarda bubble»
bölməsində düymələr var):

1. **Əlçatanlıq (Accessibility):** «Ayarları aç» → siyahıda
   «Yazı — başqa proqramlarda yoxlama» → yandırın.
2. **Başqa proqramların üzərində göstərmək:** «Ayarları aç» →
   Yazı üçün icazəni yandırın.
3. **Xiaomi/MIUI:** əlavə olaraq Ayarlar → Proqramlar → Yazı →
   «Avtomatik başlatma»nı yandırın və batareya məhdudiyyətini
   «Məhdudiyyət yoxdur» edin, yoxsa sistem xidməti bağlaya bilər.

Texniki qeyd: Android layihəsi CI-da hər dəfə yenidən generasiya
olunur; native kod `android-native/` qovluğundadır və
`scripts/patch-android.mjs` onu Capacitor hook-ları
(`capacitor:sync:after`) ilə avtomatik salır — workflow faylını
dəyişmək lazım deyil. Native yoxlayıcı Java ilə yazılıb (Capacitor
şablonunda Kotlin yoxdur) və eyni `dict/az-compact.txt` lüğətini oxuyur.


## What is not built yet

Being explicit, because the repo currently stops at step 4 of 9
(plus the AZLEKS half of step 8):

- **5. LLM layers** — grammar, LLM style (the deterministic style layer
  above is the placeholder seam), LLM punctuation pass, verifier pass,
  rewrite pane. Not started.
- **6. Feedback loop** — `feedback/*.jsonl`, `scripts/feedback-to-fixtures.mjs`,
  `scripts/eval.mjs`, `tests/fixtures/`. Not started (the `eval` and
  `feedback:to-fixtures` npm scripts therefore do not run yet).
- **7. CLI** — `src/cli.js`, pre-commit hook. Not started.
- **8. LanguageTool adapter** — not started (AZLEKS lookup is built, see
  above). Note LanguageTool ships no Azerbaijani rule set, so this may
  never be worth building.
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
3. **Spelling and deterministic punctuation may be `error`; judgement calls
   (commas, final period) are only ever `suggestion`. Names may be wrong.**
   A capitalised word we cannot match is assumed to be a name rather than a
   misspelling. This trades recall for precision, which is the right trade for
   a tool that must not cry wolf.
4. **Foreign-script text is out of scope.** Cyrillic/Arabic/CJK words are
   skipped, not flagged.
5. **Offsets are UTF-16 offsets into NFC-normalised text.** `normalizeNfc()`
   returns a map back to the original string when a caller needs it (the CLI
   will).
6. **Layer priority in the merger:** error > suggestion, then spelling >
   grammar > punctuation > style > clarity, then confidence, then
   earlier/longer span. Clarity spans may overlap small fixes inside them.

## Limitations

- Coverage is ~78 % of running text on a Wikipedia sample; rare compounds and
  proper nouns are the gap. `dictionary.txt` is the answer for your own names.
- No inline checking in Gmail, Docs or Slack — this is a paste-in destination
  by design.
- Comma checking is partly judgement; the implemented comma rules therefore
  default to `suggestion`, never `error`, and only cover safe cases
  (conjunctions and sentence openers), not full Azerbaijani comma grammar.
- The installed PWA / Android APK without a reachable server checks
  punctuation + deterministic style and compact-dictionary spelling. Only AZLEKS needs the
  Node server.
- The editor's highlight backdrop mirrors the textarea's font metrics;
  exotic browser zoom/font substitution could misalign underlines by a
  line. Not yet verified on a real Android device.

## Configuration

Copy `.env.example` to `.env` (git-ignored). With no keys set, the tool is
"Local only" and every non-LLM feature still works.

## License notes

Dictionary data keeps its own licenses (MPL-2.0 / MIT, see
`dict/SOURCES.md`). The code in this repository is not yet licensed.

## Development

```bash
npm test                          # 125 tests, no network (AZLEKS mocked)
npm run build:dict                # (re)build the word list
npm run build:dict -- --offline   # rebuild from cached downloads
npm run build:web                 # PWA icons + client checker + dist-web/
npm run android:sync              # build:web + cap sync (needs android/ first:
                                  # npm run android:add, or let CI do it)
```

Android APKs are built by GitHub Actions (`.github/workflows/android.yml`,
manual dispatch or relevant pushes) and downloaded from the run's
`yazi-debug-apk` artifact — no Android Studio needed locally.
