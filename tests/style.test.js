// tests/style.test.js — deterministic blue style + purple clarity layer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkStyle } from '../src/layers/style.js';
import { checkRulesOnly } from '../src/client-check.js';

const byRule = (issues, rule) => issues.filter((i) => i.rule === rule);

test('repeated word is a blue style suggestion, never an error', () => {
  const issues = checkStyle('Bu gün hava çox çox gözəldir.');
  const found = byRule(issues, 'repeated-word');
  assert.equal(found.length, 1);
  assert.equal(found[0].type, 'style');
  assert.equal(found[0].severity, 'suggestion');
  assert.equal(found[0].original, 'çox çox');
  assert.equal(found[0].replacement, 'çox');
});

test('legit Azerbaijani reduplication is not flagged', () => {
  for (const text of [
    'O, yavaş yavaş yeriyirdi.',
    'Uşaqlar bir bir gəldilər.',
    'Tez tez nəfəs alırdı.',
    'Az az yeyirdi.',
  ]) {
    assert.equal(byRule(checkStyle(text), 'repeated-word').length, 0, text);
  }
});

test('repeated word across punctuation or lines is left alone', () => {
  assert.equal(byRule(checkStyle('Çox, çox gözəl idi.'), 'repeated-word').length, 0);
  assert.equal(byRule(checkStyle('gözəl\ngözəl bir gün'), 'repeated-word').length, 0);
});

test('wordiness patterns suggest the shorter form', () => {
  const issues = checkStyle('Yağış səbəbindən dolayı yol bağlandı, nəticə olaraq gecikdik.');
  const found = byRule(issues, 'wordiness');
  assert.deepEqual(found.map((i) => i.replacement), ['səbəbindən', 'nəticədə']);
  assert.ok(found.every((i) => i.type === 'style' && i.severity === 'suggestion'));
});

test('wordiness preserves sentence-start capitalisation', () => {
  const found = byRule(checkStyle('İlk öncə bunu deyim.'), 'wordiness');
  assert.equal(found.length, 1);
  assert.equal(found[0].replacement, 'Əvvəlcə');
});

test('wordiness does not fire inside a longer word', () => {
  assert.equal(byRule(checkStyle('Bu, öz şəxsiyyət məsələsidir.'), 'wordiness').length, 0);
});

test('very long sentence is a purple clarity warning with no auto-fix', () => {
  const long = `O gün səhər tezdən durub pəncərədən baxanda gördü ki, `
    + `küçədə adamlar tələsik işə gedir, maşınlar siqnal verir, `
    + `uşaqlar məktəbə qaçır, satıcılar dükanları açır, qocalar isə `
    + `parkda oturub köhnə günlərdən danışırdılar və hava da getdikcə `
    + `isindiyi üçün hamı bir az daha şən görünürdü.`;
  const found = byRule(checkStyle(long), 'long-sentence');
  assert.equal(found.length, 1);
  assert.equal(found[0].type, 'clarity');
  assert.equal(found[0].severity, 'suggestion');
  assert.equal(found[0].replacement, null);
});

test('normal-length sentences get no clarity warning', () => {
  const text = 'Sabah hava yaxşı olacaq. Biz bağa gedəcəyik və orada bütün gün qalacağıq.';
  assert.equal(byRule(checkStyle(text), 'long-sentence').length, 0);
});

test('style layer can be disabled and respects protected spans', () => {
  assert.deepEqual(checkStyle('çox çox', { style: { enabled: false } }), []);
  const withUrl = checkStyle('Bax https://example.az/çox-çox səhifəsinə.');
  assert.ok(withUrl.every((i) => !i.original.includes('example')));
});

test('offline client check includes style but still fakes no spelling', () => {
  const result = checkRulesOnly('Kitabxna çox çox böyükdür.');
  assert.ok(result.issues.some((i) => i.rule === 'repeated-word'));
  assert.ok(result.issues.every((i) => i.type !== 'spelling'));
});
