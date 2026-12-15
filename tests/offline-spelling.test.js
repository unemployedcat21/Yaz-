// tests/offline-spelling.test.js — compact on-device dictionary +
// client spelling (the phone fix: no server, spelling still checked).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  encodeCompactDictionary,
  decodeCompactDictionary,
  freqBucket,
  bucketFreq,
} from '../src/spell/compact-dict.js';
import { checkOnDevice, checkRulesOnly, personalFromWords } from '../src/client-check.js';
import { buildCompactDictionary } from '../scripts/build-web.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function smallDict() {
  return decodeCompactDictionary(encodeCompactDictionary([
    ['kitab', 500000], ['kitabxana', 20000], ['kitabına', 900000],
    ['məktəb', 800000], ['məktəbə', 300000], ['görüşdüm', 5000],
    ['gözəl', 400000], ['çox', 9000000], ['böyükdür', 100000],
    ['gözəldir', 10000], ['və', 18000000], ['salam', 1000000],
    ['dünya', 900000], ['bu', 9000000], ['gün', 800000],
    ['hava', 700000], ['yaşayır', 100000], ['oxuyur', 50000],
    ['bakıda', 200000], ['orfoqrafiya', 0],
  ]));
}

test('compact dictionary encode/decode roundtrip with front-coding', () => {
  const dict = smallDict();
  assert.equal(dict.size, 20);
  assert.ok(dict.knows('kitabxana'));
  assert.ok(dict.knows('Kitabxana')); // case-insensitive, Azerbaijani casing
  assert.ok(dict.knows('ORFOQRAFİYA'));
  assert.ok(!dict.knows('kitabxna'));
  assert.ok(!dict.knows(''));
  // Frequency buckets preserve ranking order, exact values are not kept.
  assert.ok(dict.freqOf('və') > dict.freqOf('kitabxana'));
  assert.equal(dict.freqOf('orfoqrafiya'), 0); // known, frequency unknown
  assert.equal(freqBucket(0), 0);
  assert.ok(bucketFreq(freqBucket(123456)) >= 100000);
});

test('compact dictionary from committed data fits the size budget', () => {
  const { text, words } = buildCompactDictionary({ root: ROOT });
  const bytes = Buffer.byteLength(text, 'utf8');
  assert.ok(words > 70000, `expected >70k words, got ${words}`);
  assert.ok(bytes < 2_000_000, `compact dictionary ${bytes} bytes exceeds 2 MB budget`);
  const dict = decodeCompactDictionary(text);
  assert.equal(dict.size, words);
  assert.ok(dict.knows('kitabxana'));
  assert.ok(dict.knows('məktəb'));
});

test('on-device check flags spelling with suggestions, no server', () => {
  const dict = smallDict();
  const result = checkOnDevice('Kitabxna çox böyükdür və gözəldir.', { dictionary: dict });
  assert.equal(result.mode, 'on-device');
  assert.equal(result.dictionary.compact, true);
  assert.equal(result.dictionary.size, dict.size);
  const spelling = result.issues.filter((i) => i.type === 'spelling');
  assert.equal(spelling.length, 1);
  assert.equal(spelling[0].original, 'Kitabxna');
  // Ranked by frequency: kitabına (900k) beats kitabxana (20k) in this fixture.
  assert.equal(spelling[0].suggestions[0], 'Kitabına');
  assert.ok(spelling[0].suggestions.includes('Kitabxana'));
});

test('on-device restoration: plain letters and sh/ch digraphs', () => {
  const dict = smallDict();
  const plain = checkOnDevice('Mektebe getdim.', { dictionary: dict });
  const mektebe = plain.issues.find((i) => i.original === 'Mektebe');
  assert.ok(mektebe, 'mektebe flagged');
  assert.equal(mektebe.replacement, 'Məktəbə');

  const digraph = checkOnDevice('Dostumla gorushdum.', { dictionary: dict });
  const gorushdum = digraph.issues.find((i) => i.original === 'gorushdum');
  assert.ok(gorushdum, 'gorushdum flagged');
  assert.equal(gorushdum.replacement, 'görüşdüm');
});

test('on-device check leaves known words, names and personal words alone', () => {
  const dict = smallDict();
  const clean = checkOnDevice('Salam, dünya. Bu gün hava çox gözəldir.', { dictionary: dict });
  assert.equal(clean.issues.filter((i) => i.type === 'spelling').length, 0);

  // Unknown capitalised name with no confident suggestion: not flagged.
  const name = checkOnDevice('Dmitriy Bakıda yaşayır.', { dictionary: dict });
  assert.ok(name.issues.every((i) => i.original !== 'Dmitriy'));

  // Personal dictionary word: never flagged.
  const personal = checkOnDevice('Bu flurboz sözüdür.', {
    dictionary: dict,
    personalWords: ['flurboz'],
  });
  assert.ok(personal.issues.every((i) => i.original !== 'flurboz'));
  assert.ok(personalFromWords(['Flurboz']).has('flurboz'));
});

test('without a dictionary the client check stays honestly rules-only', () => {
  const result = checkRulesOnly('Kitabxna çox böyükdür.');
  assert.equal(result.mode, 'rules-only');
  assert.equal(result.dictionary.size, 0);
  assert.ok(result.issues.every((i) => i.type !== 'spelling'));

  const degraded = checkOnDevice('Kitabxna.', { dictionary: null });
  assert.equal(degraded.mode, 'rules-only');
});
