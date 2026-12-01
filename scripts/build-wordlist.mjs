#!/usr/bin/env node
// scripts/build-wordlist.mjs
//
// Builds /dict/az-wordlist.txt (the offline spelling source) from downloadable
// sources only:
//
//   1. Hunspell Azerbaijani dictionary  (az.aff + az.dic, Mozilla Azerbaijan)
//      → stems plus every affixed form our bounded expander can derive
//   2. LocalDoc/azerbaijani_spelling_dictionary_2021 (Hugging Face)
//      → the 2021 spelling dictionary, 83k headwords
//   3. LocalDoc/azerbaijani_words_frequency (Hugging Face)
//      → 80k real-world word forms; also the ranking source for suggestions
//
// Each source and its license is recorded in /dict/SOURCES.md.
// Nothing here is scraped; everything is a direct, documented download.
//
// Usage:
//   npm run build:dict            # download (cached) + rebuild
//   npm run build:dict -- --offline   # rebuild from already-downloaded files

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parquetReadObjects } from 'hyparquet';
import { parseAff, parseDic, expandForms } from '../src/spell/hunspell.js';
import { azLower, nfc } from '../src/core/unicode.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DICT = path.join(ROOT, 'dict');

const SOURCES = [
  {
    id: 'hunspell',
    title: 'Hunspell Azerbaijani dictionary (az.aff + az.dic)',
    url: 'https://raw.githubusercontent.com/mozillaz/spellchecker/master/dictionaries/',
    files: ['az.aff', 'az.dic'],
    license: 'MPL-2.0',
    licenseUrl: 'https://raw.githubusercontent.com/mozillaz/spellchecker/master/LICENSE',
    author: 'Mozilla Azerbaijan (word list provided by azerdict.com)',
    note: 'Stems + affix expansion. Affix chains are depth-limited to keep memory sane.',
  },
  {
    id: 'spelling2021',
    title: 'LocalDoc Azerbaijani spelling dictionary 2021',
    url: 'https://huggingface.co/datasets/LocalDoc/azerbaijani_spelling_dictionary_2021',
    files: ['az.source-spelling2021.parquet'],
    remote: 'https://huggingface.co/datasets/LocalDoc/azerbaijani_spelling_dictionary_2021/resolve/main/data/train-00000-of-00001.parquet',
    license: 'MIT (dataset packaging); headwords from "Azərbaycan dilinin orfoqrafiya lüğəti", 7th ed. 2021',
    licenseUrl: 'https://huggingface.co/datasets/LocalDoc/azerbaijani_spelling_dictionary_2021',
    author: 'LocalDoc',
    note: '83,829 headwords.',
  },
  {
    id: 'freq',
    title: 'LocalDoc Azerbaijani word frequency list',
    url: 'https://huggingface.co/datasets/LocalDoc/azerbaijani_words_frequency',
    files: ['az.source-freq.parquet'],
    remote: 'https://huggingface.co/datasets/LocalDoc/azerbaijani_words_frequency/resolve/main/data/train-00000-of-00001.parquet',
    license: 'MIT',
    licenseUrl: 'https://huggingface.co/datasets/LocalDoc/azerbaijani_words_frequency',
    author: 'LocalDoc (derived from the AzTC corpus)',
    note: '80,000 word forms with corpus frequencies. Used to rank suggestions.',
  },
];

const AZ_LETTERS = new Set('abcçdeəfgğhxıijkqlmnoöprsştuüvyz'.split(''));
/** Cyrillic lookalikes that sneak into Azerbaijani corpora. */
const HOMOGLYPHS = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 's', у: 'u', х: 'x', к: 'k', м: 'm',
  т: 't', н: 'n', в: 'v', д: 'd', л: 'l', и: 'i', й: 'y', ј: 'j', һ: 'h',
  ә: 'ə', ғ: 'ğ', ң: 'n', ө: 'ö', ұ: 'u', ү: 'ü', һ: 'h', җ: 'j',
};

function repairHomoglyphs(word) {
  let out = '';
  for (const ch of word) out += HOMOGLYPHS[ch] ?? ch;
  return out;
}

/**
 * Clean and validate one candidate word.
 * @returns {string|null} the canonical lowercase form, or null if unusable
 */
function canonical(word) {
  if (typeof word !== 'string') return null;
  let w = nfc(word).trim();
  if (!w || w.length > 40) return null;
  w = repairHomoglyphs(w);
  w = azLower(w);
  // Normalise apostrophes, collapse hyphens, drop dangling joiners.
  w = w.replace(/[\u2018\u2019\u02BC\u0060`]/g, "'");
  w = w.replace(/[\u2010\u2011]/g, '-');
  w = w.replace(/^[-']+|[-']+$/g, '');
  w = w.replace(/-{2,}/g, '-');
  if (w.length < 2) return null;
  for (const ch of w) {
    if (ch === '-' || ch === "'") continue;
    if (!AZ_LETTERS.has(ch)) return null;
  }
  if (!/[abcçdeəfgğhxıijkqlmnoöprsştuüvyz]/.test(w)) return null;
  return w;
}

async function download(url, dest, { offline = false } = {}) {
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
    return { path: dest, cached: true };
  }
  if (offline) throw new Error(`--offline verildi, amma fayl yoxdur: ${dest}`);
  process.stdout.write(`  ↓ ${url}\n`);
  const res = await fetch(url, { headers: { 'user-agent': 'Yazi/1.0 wordlist build (one-off)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
  return { path: dest, cached: false };
}

async function readParquetColumn(file, column) {
  const buf = fs.readFileSync(file);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const rows = await parquetReadObjects({ file: ab });
  return rows.map((r) => r[column]);
}

async function main() {
  const offline = process.argv.includes('--offline');
  fs.mkdirSync(DICT, { recursive: true });

  const report = [];
  const words = new Set();
  const freq = new Map();

  // ---- 1. Hunspell stems + affix expansion -------------------------------
  console.log('\n1) Hunspell az lüğəti');
  for (const name of SOURCES[0].files) {
    await download(`${SOURCES[0].url}${name}`, path.join(DICT, name), { offline });
  }
  const affText = fs.readFileSync(path.join(DICT, 'az.aff'), 'utf8');
  const dicText = fs.readFileSync(path.join(DICT, 'az.dic'), 'utf8');
  const aff = parseAff(affText);
  const dicMap = parseDic(dicText, aff.flagMode);

  const stems = [];
  for (const stem of dicMap.keys()) {
    const c = canonical(stem);
    if (c) stems.push(c);
  }
  for (const s of stems) words.add(s);

  const t0 = Date.now();
  const forms = expandForms(dicMap, aff.rulesByFlag, { maxDepth: 3, maxFormsPerStem: 400 });
  let expandedCount = 0;
  for (const form of forms) {
    const c = canonical(form);
    if (!c) continue;
    if (!words.has(c)) expandedCount += 1;
    words.add(c);
  }
  const ms = Date.now() - t0;
  console.log(`   köklər: ${stems.length}, əlavə formalar: ${expandedCount} (${ms} ms)`);
  report.push({
    id: 'hunspell',
    counts: `${stems.length} stems + ${expandedCount} generated affix forms (depth 3)`,
  });

  // ---- 2. Spelling dictionary 2021 ---------------------------------------
  console.log('\n2) Orfoqrafiya lüğəti 2021 (Hugging Face)');
  const spellingFile = path.join(DICT, SOURCES[1].files[0]);
  await download(SOURCES[1].remote, spellingFile, { offline });
  const spellingWords = await readParquetColumn(spellingFile, 'words');
  let added2021 = 0;
  for (const raw of spellingWords) {
    const c = canonical(raw);
    if (!c) continue;
    if (!words.has(c)) added2021 += 1;
    words.add(c);
  }
  console.log(`   oxundu: ${spellingWords.length}, yeni: ${added2021}`);
  report.push({ id: 'spelling2021', counts: `${spellingWords.length} headwords, ${added2021} new` });

  // ---- 3. Word frequency --------------------------------------------------
  console.log('\n3) Söz tezliyi (Hugging Face)');
  const freqFile = path.join(DICT, SOURCES[2].files[0]);
  await download(SOURCES[2].remote, freqFile, { offline });
  const buf = fs.readFileSync(freqFile);
  const rows = await parquetReadObjects({
    file: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  });
  let addedFreq = 0;
  for (const row of rows) {
    const c = canonical(row.Word);
    if (!c) continue;
    const f = Number(row.Frequency);
    if (!Number.isFinite(f)) continue;
    freq.set(c, Math.max(freq.get(c) ?? 0, f));
    if (!words.has(c)) addedFreq += 1;
    words.add(c);
  }
  console.log(`   oxundu: ${rows.length}, yeni: ${addedFreq}`);
  report.push({ id: 'freq', counts: `${rows.length} rows, ${addedFreq} new` });

  // ---- Write ------------------------------------------------------------
  const sorted = [...words].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const wordlistPath = path.join(DICT, 'az-wordlist.txt');
  const header = [
    '# Yazı — merged Azerbaijani word list (generated, do not edit).',
    `# ${sorted.length} words. Built ${new Date().toISOString()}.`,
    '# Plain text, one word per line. Rebuild with: npm run build:dict',
    '# Sources and licenses: dict/SOURCES.md',
    '',
  ].join('\n');
  fs.writeFileSync(wordlistPath, header + sorted.join('\n') + '\n', 'utf8');

  const freqLines = ['# word<TAB>frequency (generated from LocalDoc/azerbaijani_words_frequency)'];
  for (const [w, f] of [...freq.entries()].sort((a, b) => b[1] - a[1])) freqLines.push(`${w}\t${f}`);
  fs.writeFileSync(path.join(DICT, 'az-wordfreq.tsv'), `${freqLines.join('\n')}\n`, 'utf8');

  // Small committed fallback so a fresh clone still checks something.
  const core = sorted.slice(0, 0).concat([...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 600).map(([w]) => w));
  if (core.length) {
    fs.writeFileSync(
      path.join(DICT, 'core-words.txt'),
      [
        '# Yazı — küçük ehtiyat siyahı (git-ə daxildir).',
        '# Yalnız npm run build:dict işlədilməmişdən əvvəl işləyir.',
        '# Ən çox işlənən 600 söz.',
        '',
        ...core.sort(),
      ].join('\n') + '\n',
      'utf8',
    );
  }

  const sizeMb = (fs.statSync(wordlistPath).size / 1048576).toFixed(1);
  console.log(`\n✓ ${sorted.length} söz yazıldı → dict/az-wordlist.txt (${sizeMb} MB)`);
  console.log(`✓ ${freq.size} tezlik qeydi → dict/az-wordfreq.tsv`);

  // ---- SOURCES.md -------------------------------------------------------
  const lines = [
    '# Yazı — sözlük mənbələri',
    '',
    `Bu fayl \`npm run build:dict\` tərəfindən yenilənir. Son qurulma: ${new Date().toISOString()}`,
    '',
    'Yazının oflayn yazılış yoxlaması yalnız aşağıdakı **yüklənə bilən** mənbələrdən qurulur.',
    'Heç bir mənbə scraping ilə toplanmır; hamısı birbaşa, sənədləşdirilmiş yükləmədir.',
    '',
    '| Mənbə | Lisenziya | Nə verir | Say |',
    '| --- | --- | --- | --- |',
  ];
  for (const src of SOURCES) {
    const r = report.find((x) => x.id === src.id);
    lines.push(`| [${src.title}](${src.url}) | ${src.license} | ${src.note} | ${r ? r.counts : '—'} |`);
  }
  lines.push(
    '',
    '## Ətraflı',
    '',
    ...SOURCES.flatMap((src) => [
      `### ${src.title}`,
      '',
      `- URL: ${src.remote ?? src.url}`,
      `- Lisenziya: ${src.license}`,
      `- Lisenziya sənədi: ${src.licenseUrl}`,
      `- Müəllif / tərtibçi: ${src.author}`,
      `- Lokal fayl: ${src.files.map((f) => `\`dict/${f}\``).join(', ')}`,
      `- Qeyd: ${src.note}`,
      '',
    ]),
    '## Yenidən qurma',
    '',
    '```bash',
    'npm run build:dict          # yüklə (keşlənir) və yenidən qur',
    'npm run build:dict -- --offline   # yalnız artıq yüklənmiş fayllardan',
    '```',
    '',
    'Yüklənmiş xam mənbə faylları `dict/` içində qalır və git-ə daxil edilmir',
    '(`.gitignore`), çünki onlar böyükdür və yenidən yüklənə bilər.',
    '',
  );
  fs.writeFileSync(path.join(DICT, 'SOURCES.md'), `${lines.join('\n')}\n`, 'utf8');
  console.log('✓ dict/SOURCES.md yeniləndi');
}

main().catch((err) => {
  console.error(`\n✗ Qurulma alınmadı: ${err.message}`);
  process.exitCode = 1;
});
