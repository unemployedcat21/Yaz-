// tests/merge.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeIssues, countByType, filterIssues, applyIssues, spansOverlap } from '../src/core/merge.js';
import { createIssue, issueMatchesText, isLowConfidence, normalizeSuggestions } from '../src/core/issue.js';

function issue(overrides) {
  return createIssue({
    type: 'spelling',
    severity: 'error',
    explanation_az: 'Səhv yazılış.',
    source: 'test',
    confidence: 0.9,
    suggestions: ['düzgün'],
    ...overrides,
  });
}

test('createIssue validates and fills defaults', () => {
  const i = issue({ start: 0, end: 3, original: 'abc' });
  assert.equal(i.replacement, 'düzgün');
  assert.equal(i.severity, 'error');
  assert.equal(i.confidence, 0.9);
});

test('createIssue rejects malformed input', () => {
  assert.throws(() => issue({ start: 0, end: 0, original: '' }), /empty or inverted span/);
  assert.throws(() => issue({ start: 0, end: 3, original: 'abc', type: 'nope' }), /unknown issue type/);
  assert.throws(() => issue({ start: 0, end: 3, original: 'abc', severity: 'bad' }), /unknown severity/);
  assert.throws(() => issue({ start: 0, end: 3, original: 'abc', explanation_az: '  ' }), /explanation_az/);
});

test('suggestions are deduped, trimmed and capped', () => {
  assert.deepEqual(normalizeSuggestions([' a ', 'a', 'b', '', 'c'], 'x'), ['a', 'b', 'c']);
  assert.deepEqual(normalizeSuggestions(['x'], 'x'), []);
  assert.equal(normalizeSuggestions(Array.from({ length: 20 }, (_, i) => `s${i}`), 'x').length, 8);
});

test('merger drops issues whose span does not match the text', () => {
  const text = 'Salam dünya';
  const good = issue({ start: 0, end: 5, original: 'Salam' });
  const bogus = issue({ start: 0, end: 5, original: 'WRONG' });
  const merged = mergeIssues([good, bogus], { text });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].original, 'Salam');
});

test('merger drops exact duplicates', () => {
  const text = 'Salam dünya';
  const a = issue({ start: 0, end: 5, original: 'Salam' });
  const b = issue({ start: 0, end: 5, original: 'Salam' });
  assert.equal(mergeIssues([a, b], { text }).length, 1);
});

test('errors beat suggestions on overlapping spans', () => {
  const text = 'Salam dünya';
  const suggestion = issue({
    start: 0,
    end: 11,
    original: 'Salam dünya',
    type: 'style',
    severity: 'suggestion',
    confidence: 0.99,
    suggestions: ['Salam, dünya'],
  });
  const error = issue({ start: 0, end: 5, original: 'Salam', confidence: 0.5 });
  const merged = mergeIssues([suggestion, error], { text });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].severity, 'error');
});

test('higher confidence wins within the same severity and type', () => {
  const text = 'Salam dünya';
  const low = issue({ start: 0, end: 5, original: 'Salam', confidence: 0.4, suggestions: ['A'] });
  const high = issue({ start: 0, end: 5, original: 'Salam', confidence: 0.95, suggestions: ['B'] });
  const merged = mergeIssues([low, high], { text });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].suggestions[0], 'B');
});

test('non-overlapping issues all survive and are sorted by position', () => {
  const text = 'Salam dünya necəsən';
  const a = issue({ start: 12, end: 19, original: 'necəsən' });
  const b = issue({ start: 0, end: 5, original: 'Salam' });
  const c = issue({ start: 6, end: 11, original: 'dünya' });
  const merged = mergeIssues([a, b, c], { text });
  assert.deepEqual(merged.map((i) => i.start), [0, 6, 12]);
});

test('touching spans do not overlap', () => {
  assert.equal(spansOverlap({ start: 0, end: 5 }, { start: 5, end: 9 }), false);
  assert.equal(spansOverlap({ start: 0, end: 6 }, { start: 5, end: 9 }), true);
});

test('countByType counts each type', () => {
  const text = 'Salam dünya';
  const merged = mergeIssues(
    [
      issue({ start: 0, end: 5, original: 'Salam' }),
      issue({ start: 6, end: 11, original: 'dünya', type: 'style', severity: 'suggestion' }),
    ],
    { text },
  );
  assert.deepEqual(countByType(merged), { spelling: 1, grammar: 0, punctuation: 0, style: 1, clarity: 0 });
});

test('filterIssues honours hidden and ignored types', () => {
  const list = [
    issue({ start: 0, end: 5, original: 'Salam' }),
    issue({ start: 6, end: 11, original: 'dünya', type: 'style', severity: 'suggestion' }),
  ];
  assert.equal(filterIssues(list, { ignoredTypes: ['style'] }).length, 1);
  assert.equal(filterIssues(list, { types: ['style'] }).length, 1);
  assert.equal(filterIssues(list, { severities: ['error'] }).length, 1);
});

test('applyIssues builds clean text and never overlaps', () => {
  const text = 'Salam  dünya';
  const merged = mergeIssues(
    [issue({ start: 5, end: 7, original: '  ', replacement: ' ', type: 'punctuation' })],
    { text },
  );
  assert.equal(applyIssues(text, merged), 'Salam dünya');
});

test('issueMatchesText guards against offset drift', () => {
  const text = 'Salam dünya';
  assert.equal(issueMatchesText({ start: 0, end: 5, original: 'Salam' }, text), true);
  assert.equal(issueMatchesText({ start: 0, end: 5, original: 'Salom' }, text), false);
  assert.equal(issueMatchesText({ start: -1, end: 5, original: 'Salam' }, text), false);
});

test('low confidence is flagged', () => {
  assert.equal(isLowConfidence(issue({ start: 0, end: 1, original: 'a', confidence: 0.3 })), true);
  assert.equal(isLowConfidence(issue({ start: 0, end: 1, original: 'a', confidence: 0.9 })), false);
});
