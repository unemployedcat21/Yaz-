// tests/unicode.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  azUpper,
  azLower,
  azCapitalize,
  azSentenceCase,
  nfc,
  normalizeNfc,
  mapRangeToOriginal,
  iterateWords,
  countWords,
  lineColAtIndex,
  splitLines,
  isAzWord,
  toPlainLetters,
  squashWhitespace,
} from '../src/core/unicode.js';

test('NFC normalisation is applied', () => {
  const decomposed = 'A\u0307'; // A + combining dot above
  assert.equal(decomposed.length, 2);
  assert.equal(nfc(decomposed), 'A\u0307'.normalize('NFC'));
  assert.equal(nfc(decomposed).length, 1);
});

test('Azerbaijani uppercase: i -> İ, ı -> I', () => {
  assert.equal(azUpper('i'), 'İ');
  assert.equal(azUpper('ı'), 'I');
  assert.equal(azUpper('istanbul'), 'İSTANBUL');
  assert.equal(azUpper('ılıq'), 'ILIQ');
  // Turkish/English casing would give "ISTANBUL" / "İLIQ" — both wrong here.
  assert.notEqual(azUpper('istanbul'), 'istanbul'.toUpperCase().replace(/^i/, 'I'));
});

test('Azerbaijani lowercase: I -> ı, İ -> i', () => {
  assert.equal(azLower('I'), 'ı');
  assert.equal(azLower('İ'), 'i');
  assert.equal(azLower('İSTANBUL'), 'istanbul');
  assert.equal(azLower('ILIQ'), 'ılıq');
  // Round-trip must be stable for pure Azerbaijani words.
  assert.equal(azLower(azUpper('şəhərlərin')), 'şəhərlərin');
});

test('casing handles the remaining special letters', () => {
  assert.equal(azUpper('əöüçşğ'), 'ƏÖÜÇŞĞ');
  assert.equal(azLower('ƏÖÜÇŞĞ'), 'əöüçşğ');
  // ASCII letters behave normally.
  assert.equal(azUpper('abc'), 'ABC');
  assert.equal(azLower('ABC'), 'abc');
});

test('azCapitalize uppercases only the first letter', () => {
  assert.equal(azCapitalize('istanbul'), 'İstanbul');
  assert.equal(azCapitalize('ılıq'), 'Ilıq');
  assert.equal(azCapitalize('şəhər'), 'Şəhər');
});

test('azSentenceCase lowercases the tail', () => {
  assert.equal(azSentenceCase('İSTANBUL'), 'İstanbul');
  assert.equal(azSentenceCase('səhər'), 'Səhər');
});

test('normalizeNfc maps offsets back to the original string', () => {
  const src = 'a\u0307 b'; // decomposed, 4 UTF-16 units
  const { text, startOfSource, endOfSource } = normalizeNfc(src);
  assert.equal(src.length, 4);
  assert.equal(text.length, 3);
  // First character of output came from the first two units of the source.
  const range = mapRangeToOriginal({ startOfSource, endOfSource }, 0, 1);
  assert.deepEqual(range, { start: 0, end: 2 });
});

test('normalizeNfc leaves already-NFC text untouched', () => {
  const src = 'Azərbaycan dili gözəldir.';
  const { text } = normalizeNfc(src);
  assert.equal(text, src);
});

test('word iteration finds Azerbaijani words with correct offsets', () => {
  const text = 'Salam, dünya! Kitabxana açıqdır.';
  const words = iterateWords(text);
  assert.deepEqual(words.map((w) => w.word), ['Salam', 'dünya', 'Kitabxana', 'açıqdır']);
  // offsets must slice back to the same text
  for (const w of words) assert.equal(text.slice(w.start, w.end), w.word);
});

test('word iteration keeps internal apostrophes and hyphens', () => {
  const text = "Nizami'nin ab-hava proqramı";
  const words = iterateWords(text);
  assert.deepEqual(words.map((w) => w.word), ["Nizami'nin", 'ab-hava', 'proqramı']);
});

test('word iteration does not attach trailing punctuation to a word', () => {
  const text = 'Salam- dünya.';
  const words = iterateWords(text);
  assert.deepEqual(words.map((w) => w.word), ['Salam', 'dünya']);
});

test('countWords counts tokens', () => {
  assert.equal(countWords('bir iki üç'), 3);
  assert.equal(countWords(''), 0);
  assert.equal(countWords('   '), 0);
});

test('isAzWord accepts only Azerbaijani letters', () => {
  assert.equal(isAzWord('Azərbaycan'), true);
  assert.equal(isAzWord('şəhər'), true);
  assert.equal(isAzWord('hello'), true); // ASCII letters are a subset
  assert.equal(isAzWord('naïve'), false); // ï is not in the alphabet
  assert.equal(isAzWord(''), false);
});

test('toPlainLetters strips special letters for comparison', () => {
  assert.equal(toPlainLetters('şəhər'), 'seher');
  assert.equal(toPlainLetters('qızıl'), 'qizil');
  assert.equal(toPlainLetters('Gözəl'), 'gozel');
});

test('lineColAtIndex reports 1-based line and column', () => {
  const text = 'abc\ndef';
  assert.deepEqual(lineColAtIndex(text, 0), { line: 1, col: 1 });
  assert.deepEqual(lineColAtIndex(text, 2), { line: 1, col: 3 });
  assert.deepEqual(lineColAtIndex(text, 4), { line: 2, col: 1 });
  assert.deepEqual(lineColAtIndex(text, 6), { line: 2, col: 3 });
});

test('splitLines keeps offsets', () => {
  const lines = splitLines('ab\ncd\n');
  assert.deepEqual(lines.map((l) => l.text), ['ab', 'cd', '']);
  assert.deepEqual(lines.map((l) => l.start), [0, 3, 6]);
});

test('squashWhitespace collapses runs and trims', () => {
  assert.equal(squashWhitespace('  a   b  '), 'a b');
  assert.equal(squashWhitespace('a\u00a0b'), 'a b');
});
