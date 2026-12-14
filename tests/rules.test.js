// tests/rules.test.js — step 3 strict punctuation rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRules } from '../src/layers/rules.js';
import { checkSpelling } from '../src/layers/spelling.js';
import { mergeIssues, applyIssues } from '../src/core/merge.js';
import { WordList } from '../src/spell/wordlist.js';

const byRule = (issues, rule) => issues.filter((i) => i.rule === rule);
const fixed = (text, options) => applyIssues(text, mergeIssues(checkRules(text, options), { text }));

test('space before punctuation is removed', () => {
  const issues = checkRules('Salam , dünya ! Necəsən ?');
  assert.equal(byRule(issues, 'space-before-punctuation').length, 3);
  assert.equal(fixed('Salam , dünya !'), 'Salam, dünya!');
});

test('missing space after punctuation is added', () => {
  assert.equal(fixed('Salam,dünya.Bu gün hava gözəldir.'), 'Salam, dünya. Bu gün hava gözəldir.');
});

test('decimals and initials are not sentence boundaries', () => {
  const issues = checkRules('Qiymət 3.14 manatdır. N. Gəncəvi böyük şairdir.');
  assert.equal(byRule(issues, 'space-after-punctuation').length, 0);
  assert.equal(byRule(issues, 'sentence-capitalization').length, 0);
});

test('double spaces collapse, indentation survives', () => {
  assert.equal(fixed('Salam  dünya.  Necəsən?'), 'Salam dünya. Necəsən?');
  const indented = checkRules('Birinci sətir.\n    İkinci sətir buradadır.');
  assert.equal(byRule(indented, 'double-space').length, 0);
});

test('repeated punctuation collapses but ellipsis is preserved', () => {
  assert.equal(fixed('Doğrudan!! Bəli?? Gözlə...'), 'Doğrudan! Bəli? Gözlə...');
  assert.equal(byRule(checkRules('Gözlə... sonra danışarıq.'), 'repeated-punctuation').length, 0);
  assert.equal(fixed('Gözlə.. sonra.'), 'Gözlə. sonra.'.replace('sonra', 'Sonra'));
});

test('sentence-start capitalisation uses Azerbaijani casing', () => {
  assert.equal(fixed('salam. necəsən?'), 'Salam. Necəsən?');
  // i -> İ and ı -> I, the whole reason core/unicode.js exists
  assert.equal(fixed('işıq yandı. ışıq söndü.'), 'İşıq yandı. Işıq söndü.');
});

test('capitalisation does not fire after abbreviations or ellipsis', () => {
  const issues = checkRules('Kitablar, dəftərlər və s. alındı. Gözlə... sonra gəldi.');
  assert.equal(byRule(issues, 'sentence-capitalization').length, 0);
});

test('comma before conjunctions is a suggestion, never an error', () => {
  const issues = checkRules('Mən gəldim amma o getmişdi.');
  const commas = byRule(issues, 'comma-before-conjunction');
  assert.equal(commas.length, 1);
  assert.equal(commas[0].severity, 'suggestion');
  assert.equal(fixed('Mən gəldim amma o getmişdi.'), 'Mən gəldim, amma o getmişdi.');
  // already correct -> silent
  assert.equal(byRule(checkRules('Mən gəldim, amma o getmişdi.'), 'comma-before-conjunction').length, 0);
});

test('comma after sentence openers is suggested', () => {
  const issues = checkRules('Məsələn bu kitab çox maraqlıdır.');
  const commas = byRule(issues, 'comma-after-opener');
  assert.equal(commas.length, 1);
  assert.equal(commas[0].severity, 'suggestion');
  assert.equal(fixed('Məsələn bu kitab çox maraqlıdır.'), 'Məsələn, bu kitab çox maraqlıdır.');
});

test('missing final period is a suggestion on prose, silent on short text', () => {
  const issues = checkRules('Bu gün hava çox gözəl idi və biz gəzintiyə çıxdıq');
  const finals = byRule(issues, 'final-period');
  assert.equal(finals.length, 1);
  assert.equal(finals[0].severity, 'suggestion');
  assert.equal(byRule(checkRules('Salam dünya'), 'final-period').length, 0);
  assert.equal(byRule(checkRules('Bu gün hava çox gözəl idi.'), 'final-period').length, 0);
});

test('URLs and e-mails are never touched', () => {
  const issues = checkRules('Sayta bax: https://example.com/a,b.c və ya yaz: a.b@example.com ünvanına.');
  assert.equal(issues.filter((i) => i.rule === 'space-after-punctuation').length, 0);
});

test('rule toggles disable individual rules and the whole layer', () => {
  assert.equal(byRule(checkRules('Salam , dünya.', { rules: { spaceBefore: false } }),
    'space-before-punctuation').length, 0);
  assert.deepEqual(checkRules('salam , dünya', { rules: { enabled: false } }), []);
});

test('every rule issue span matches the text exactly', () => {
  const text = 'salam ,dünya!! məsələn bu kitab amma maraqlıdır';
  for (const issue of checkRules(text)) {
    assert.equal(text.slice(issue.start, issue.end), issue.original);
    assert.equal(issue.type, 'punctuation');
    assert.ok(issue.explanation_az.length > 0);
  }
});

test('merge integration: spelling + rules together, no overlaps', () => {
  const wordlist = new WordList({
    words: ['salam', 'gözəl', 'dünya', 'bu', 'gün', 'hava'],
    freq: new Map([['gözəl', 200000]]),
    source: 'test',
  });
  const text = 'Salam , gozel dünya.';
  const merged = mergeIssues([
    ...checkSpelling(text, { wordlist }),
    ...checkRules(text),
  ], { text });
  assert.ok(merged.some((i) => i.type === 'spelling' && i.replacement === 'gözəl'));
  assert.ok(merged.some((i) => i.rule === 'space-before-punctuation'));
  assert.equal(applyIssues(text, merged), 'Salam, gözəl dünya.');
});
