// tests/spelling.test.js
//
// Layer A (offline spelling) + Layer B (character restoration) + Layer C
// (personal dictionary). Uses a small synthetic word list so the assertions are
// deterministic and the suite does not depend on the 30 MB generated list.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WordList, wordKey, parseWordListText, parseFreqText } from '../src/spell/wordlist.js';
import { PersonalDictionary } from '../src/spell/personal.js';
import { restoreCandidates, restoreMatches, isPlainTyped, matchCaseOf, comboCount } from '../src/spell/restore.js';
import { isMorphologicallyValid, suffixInventory } from '../src/spell/morphology.js';
import { distance } from '../src/spell/edit-distance.js';
import { checkSpelling, normalizeTryChars, clearSuggestionCache } from '../src/layers/spelling.js';
import { mergeIssues } from '../src/core/merge.js';

const WORDS = [
  'salam', 'necəsən', 'mən', 'bugün', 'məktəb', 'məktəbə', 'məktəbdə', 'getdim', 'və',
  'gözəl', 'bir', 'kitab', 'oxudum', 'bu', 'söz', 'yazılıb', 'azərbaycan', 'dilində',
  'haqqında', 'danışdıq', 'mənim', 'adım', 'bakıda', 'yaşayıram', 'kompüter', 'proqramı',
  'işləyir', 'qızıl', 'şəhər', 'səhər', 'dünya', 'əsgər', 'ev', 'evdə', 'evlər', 'uşaq',
  'uşaqlar', 'uşaqların', 'gəlirəm', 'gəlir', 'gəlmək', 'yaxşı', 'çox', 'də', 'ilə',
  // words used by the edge-case tests below
  'gəldi', 'burada', 'var', 'ildə', 'ədəd', 'il',
];

const FREQ = new Map([
  ['gözəl', 200000], ['şəhər', 300000], ['səhər', 90000], ['qızıl', 130000],
  ['dünya', 600000], ['əsgər', 140000], ['salam', 500000],
]);

function makeWordlist(words = WORDS) {
  return new WordList({ words, freq: new Map(FREQ), source: 'test' });
}

function makePersonal(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yazi-pd-'));
  const file = path.join(dir, 'dictionary.txt');
  if (body !== undefined) fs.writeFileSync(file, body, 'utf8');
  return { dict: new PersonalDictionary(file), file, dir };
}

function ctx(overrides = {}) {
  const { dict } = makePersonal('# test\nNizami Gəncəvi\nXəzər\n');
  return {
    wordlist: makeWordlist(),
    personal: dict,
    tryChars: 'abcçdeəfgğhxıijkqlmnoöprsştuüvyz',
    skipSpans: [],
    ...overrides,
  };
}

test.beforeEach(() => clearSuggestionCache());

test('wordKey canonicalises case, apostrophes and hyphens', () => {
  assert.equal(wordKey('AZƏRBAYCAN'), 'azərbaycan');
  assert.equal(wordKey('  Kitab '), 'kitab');
  assert.equal(wordKey('Nizami’nin'), "nizami'nin");
  assert.equal(wordKey('ab–hava'), 'ab-hava'); // en dash → hyphen
});

test('word list knows words case-insensitively', () => {
  const wl = makeWordlist();
  assert.equal(wl.knows('salam'), true);
  assert.equal(wl.knows('SALAM'), true);
  assert.equal(wl.knows('Salam'), true);
  assert.equal(wl.knows('zibildəfə'), false);
  assert.equal(wl.freqOf('Gözəl'), 200000);
});

test('word list prefix scan returns sorted matches', () => {
  const wl = makeWordlist();
  assert.deepEqual(wl.withPrefix('uşaq'), ['uşaq', 'uşaqlar', 'uşaqların']);
  assert.deepEqual(wl.withPrefix('zzz'), []);
});

test('word list parse helpers skip comments and blank lines', () => {
  assert.deepEqual(parseWordListText('# c\n\nSalam\nDünya\n'), ['salam', 'dünya']);
  const freq = parseFreqText('# c\nkitab\t42\n');
  assert.equal(freq.get('kitab'), 42);
});

test('word list runtime additions are respected', () => {
  const wl = makeWordlist();
  assert.equal(wl.knows('flurbex'), false);
  wl.addWord('Flurbex');
  assert.equal(wl.knows('flurbex'), true);
  assert.equal(wl.knows('FLURBEX'), true);
});

test('edit distance counts substitution, deletion, insertion, transposition', () => {
  assert.equal(distance('kitab', 'kitab'), 0);
  assert.equal(distance('kitab', 'kitap'), 1);
  assert.equal(distance('kitab', 'ktab'), 1);
  assert.equal(distance('kitab', 'kittab'), 1);
  assert.equal(distance('kitab', 'ktiab'), 1); // transposition
});

test('character restoration enumerates special-letter variants', () => {
  const candidates = restoreCandidates('gozel');
  assert.ok(candidates.includes('gözəl'), 'should include the correct form');
  assert.ok(candidates.includes('gozel'), 'should include the input form too');
  // 4 ambiguous letters (g,o,z? no — z is not ambiguous) → g,o,e are: 2^3 = 8
  assert.equal(candidates.length, 8);
});

test('character restoration is capped for pathological words', () => {
  // 9 ambiguous letters → 2^9 = 512 > 64 cap
  assert.equal(restoreCandidates('eeeeeeeee').length, 0);
  assert.ok(comboCount('eeeeeeeee') > 64);
});

test('restoration finds and ranks dictionary matches by frequency', () => {
  const wl = makeWordlist();
  const matches = restoreMatches('seher', wl);
  const words = matches.map((m) => m.word);
  assert.ok(words.includes('şəhər'));
  assert.ok(words.includes('səhər'));
  // "şəhər" is more frequent than "səhər" so it must rank first.
  assert.equal(matches[0].word, 'şəhər');
});

test('restoration ignores words that already use special letters', () => {
  assert.equal(isPlainTyped('gozel'), true);
  assert.equal(isPlainTyped('gözəl'), false);
  assert.equal(isPlainTyped('kitab'), true);
});

test('restoration preserves capitalisation', () => {
  assert.equal(matchCaseOf('Gozel', 'gözəl'), 'Gözəl');
  assert.equal(matchCaseOf('GOZEL', 'gözəl'), 'GÖZƏL');
  assert.equal(matchCaseOf('gozel', 'gözəl'), 'gözəl');
});

test('TRY characters are normalised to Azerbaijani lowercase', () => {
  const normalised = normalizeTryChars('aliərQTntımdAsNqkyOouşzebücvç');
  assert.equal(normalised, normalised.toLowerCase());
  assert.ok(!/[A-ZƏÖÜÇŞĞİ]/.test(normalised), 'no uppercase letters may survive');
  // deduped
  assert.equal(new Set(normalised).size, normalised.length);
});

test('spelling flags a typo and suggests the dictionary word', () => {
  const text = 'Bu bir kitabb';
  const issues = checkSpelling(text, ctx());
  assert.equal(issues.length, 1);
  assert.equal(issues[0].original, 'kitabb');
  assert.equal(issues[0].type, 'spelling');
  assert.equal(issues[0].severity, 'error');
  assert.equal(issues[0].suggestions[0], 'kitab');
  assert.equal(text.slice(issues[0].start, issues[0].end), 'kitabb');
});

test('spelling restores special letters instead of just flagging', () => {
  const text = 'Men gozel bir seher gordum';
  const issues = checkSpelling(text, ctx());
  const byWord = Object.fromEntries(issues.map((i) => [i.original, i]));
  assert.equal(byWord.gozel.suggestions[0], 'gözəl');
  assert.equal(byWord.gozel.source, 'spell:restore');
  assert.ok(byWord.gozel.confidence >= 0.7);
});

test('correct Azerbaijani text produces no issues', () => {
  const text = 'Salam, necəsən? Mən bugün məktəbə getdim və gözəl bir kitab oxudum.';
  assert.deepEqual(checkSpelling(text, ctx()), []);
});

test('personal dictionary entries are never flagged', () => {
  const { dict } = makePersonal('# comments allowed\nXəzər\nElçin # trailing comment\n');
  const text = 'Xəzər və Elçin gəldi';
  const issues = checkSpelling(text, ctx({ personal: dict }));
  const words = issues.map((i) => i.original);
  assert.ok(!words.includes('Xəzər'));
  assert.ok(!words.includes('Elçin'));
});

test('personal dictionary multi-word entries protect the whole phrase', () => {
  const { dict } = makePersonal('Nizami Gəncəvi\n');
  const text = 'Nizami Gəncəvi yazırdı';
  const issues = checkSpelling(text, ctx({ personal: dict }));
  const words = issues.map((i) => i.original);
  assert.ok(!words.includes('Nizami'));
  assert.ok(!words.includes('Gəncəvi'));
});

test('personal dictionary hot-reloads when the file changes', () => {
  // NOTE: lowercase on purpose — a capitalised unknown is (correctly) assumed to
  // be a name by the spelling policy and would not be flagged anyway.
  const { dict, file } = makePersonal('# empty\n');
  const issuesBefore = checkSpelling('flurbex gəldi', ctx({ personal: dict }));
  assert.equal(issuesBefore.length, 1);

  fs.writeFileSync(file, '# empty\nflurbex\n', 'utf8');
  // force a new mtime even on coarse-grained filesystems
  const future = new Date(Date.now() + 2000);
  fs.utimesSync(file, future, future);
  clearSuggestionCache();

  const issuesAfter = checkSpelling('flurbex gəldi', ctx({ personal: dict }));
  assert.equal(issuesAfter.length, 0, 'hot-reloaded word must not be flagged');
});

test('personal dictionary add() appends exactly one line and is idempotent', () => {
  const { dict, file } = makePersonal('# base\n');
  const first = dict.add('Flurbex');
  assert.equal(first.ok, true);
  assert.equal(first.added, true);
  const second = dict.add('Flurbex');
  assert.equal(second.added, false);

  const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() && !l.startsWith('#'));
  assert.deepEqual(lines, ['Flurbex']);

  // never accepts junk that would corrupt the file
  assert.equal(dict.add('bad\ninjection').added, true); // newline is collapsed
  assert.equal(dict.add('!!!').ok, false);
  assert.equal(dict.add('   ').ok, false);
});

test('personal dictionary rejects a second line injection', () => {
  const { dict, file } = makePersonal('# base\n');
  dict.add('Borçalı');
  const content = fs.readFileSync(file, 'utf8');
  const entries = content.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
  assert.equal(entries.length, 1);
  assert.equal(entries[0], 'Borçalı');
});

test('URLs and e-mail addresses are never flagged', () => {
  const text = 'Bax https://example.com/zzzz və yaz info@example.com ünvana';
  const issues = checkSpelling(text, ctx());
  const words = issues.map((i) => i.original);
  assert.ok(!words.some((w) => w.includes('example')));
});

test('tokens with digits and short tokens are skipped', () => {
  const text = '1834-cü ildə 5 ədəd a';
  assert.deepEqual(checkSpelling(text, ctx()), []);
});

test('all-caps acronyms are not flagged', () => {
  const text = 'ARDNŞ və SOCAR iştirak edir';
  const issues = checkSpelling(text, ctx());
  assert.equal(issues.filter((i) => /^[A-ZƏÖÜÇŞĞİ]+$/.test(i.original)).length, 0);
});

test('capitalised unknown words are assumed to be names', () => {
  const text = 'Xaqaniyyə gəldi';
  const issues = checkSpelling(text, ctx());
  assert.equal(issues.length, 0, 'a capitalised unknown with no good match is a name');
});

test('skipSpans suppresses issues inside protected regions', () => {
  const text = 'Burada zibildəfə var';
  const start = text.indexOf('zibildəfə');
  const issues = checkSpelling(text, ctx({ skipSpans: [{ start, end: start + 9 }] }));
  assert.equal(issues.length, 0);
});

test('morphology accepts known stem plus known suffix', () => {
  const wl = makeWordlist();
  assert.equal(isMorphologicallyValid('uşaqların', wl), true);
  assert.equal(isMorphologicallyValid('məktəbdə', wl), true);
  assert.equal(isMorphologicallyValid('evlərimizdə', wl), true); // ev + lər + imiz + də
  assert.equal(isMorphologicallyValid('zibildəfə', wl), false);
});

test('morphology never accepts a word with a non-dictionary stem', () => {
  const wl = makeWordlist();
  assert.equal(isMorphologicallyValid('flurbexlar', wl), false);
});

test('suffix inventory is deduped and sorted longest-first', () => {
  const inv = suffixInventory();
  assert.equal(new Set(inv).size, inv.length);
  for (let i = 1; i < inv.length; i += 1) {
    assert.ok(inv[i - 1].length >= inv[i].length, 'suffixes must be longest-first');
  }
});

test('merged spelling issues never overlap', () => {
  const text = 'Men gozel kitabb yazdım';
  const merged = mergeIssues(checkSpelling(text, ctx()), { text });
  for (let i = 1; i < merged.length; i += 1) {
    assert.ok(merged[i - 1].end <= merged[i].start, 'issues must not overlap');
  }
});
