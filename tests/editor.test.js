// tests/editor.test.js — pure editor logic from public/editor-core.js,
// the exact module the browser loads. No DOM needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptAllSafe,
  applyFix,
  buildSegments,
  colorForIssue,
  filterIgnored,
  groupIssues,
  ignoreKey,
  isSafeAutoFix,
  issueIndexAtOffset,
  stepIssueIndex,
  visibleIssues,
} from '../public/editor-core.js';

const issue = (over) => ({
  start: 0, end: 3, original: 'abc', suggestions: [], replacement: 'xyz',
  type: 'spelling', severity: 'error', explanation_az: 'x', source: 'test',
  confidence: 0.95, ...over,
});

test('colours: red spelling, yellow punctuation/grammar, blue style, purple clarity', () => {
  assert.equal(colorForIssue(issue({ type: 'spelling' })), 'red');
  assert.equal(colorForIssue(issue({ type: 'punctuation' })), 'yellow');
  assert.equal(colorForIssue(issue({ type: 'grammar' })), 'yellow');
  assert.equal(colorForIssue(issue({ type: 'style' })), 'blue');
  assert.equal(colorForIssue(issue({ type: 'clarity' })), 'purple');
});

test('grandpa mode hides blue and purple, keeps red and yellow', () => {
  const list = [
    issue({ type: 'spelling' }), issue({ type: 'punctuation' }),
    issue({ type: 'style' }), issue({ type: 'clarity' }),
  ];
  assert.equal(visibleIssues(list).length, 4);
  assert.deepEqual(
    visibleIssues(list, { grandpa: true }).map((i) => i.type),
    ['spelling', 'punctuation'],
  );
});

test('segments split at issue boundaries and keep plain text intact', () => {
  const text = 'Salam kitabxna dünya';
  const list = [issue({ start: 6, end: 14, original: 'kitabxna' })];
  const segments = buildSegments(text, list);
  assert.equal(segments.map((s) => s.text).join(''), text);
  const marked = segments.filter((s) => s.primary !== null);
  assert.equal(marked.length, 1);
  assert.equal(marked[0].text, 'kitabxna');
});

test('clarity sentence wraps a typo: segment primary is the red issue', () => {
  const text = 'Bu kitabxna çox böyükdür və gözəldir';
  const clarity = issue({
    start: 0, end: text.length, original: text,
    type: 'clarity', severity: 'suggestion', replacement: null,
  });
  const typo = issue({ start: 3, end: 11, original: 'kitabxna' });
  const segments = buildSegments(text, [clarity, typo]);
  const typoSegment = segments.find((s) => s.text === 'kitabxna');
  assert.deepEqual(typoSegment.issueIndexes, [0, 1]);
  assert.equal(typoSegment.primary, 1);
});

test('click offset finds the smallest issue, clarity only as fallback', () => {
  const clarity = issue({ start: 0, end: 30, original: 'x'.repeat(30), type: 'clarity', replacement: null });
  const typo = issue({ start: 10, end: 18, original: 'kitabxna' });
  assert.equal(issueIndexAtOffset([clarity, typo], 12), 1);
  assert.equal(issueIndexAtOffset([clarity, typo], 25), 0);
  assert.equal(issueIndexAtOffset([typo], 18), 0); // just after the word
  assert.equal(issueIndexAtOffset([typo], 29), -1);
});

test('applyFix shifts later offsets and reports the caret', () => {
  const text = 'kitabxna və mekteb';
  const list = [
    issue({ start: 0, end: 8, original: 'kitabxna', replacement: 'kitabxana' }),
    issue({ start: 12, end: 18, original: 'mekteb', replacement: 'məktəb' }),
  ];
  const result = applyFix(text, list, 0, 'kitabxana');
  assert.equal(result.text, 'kitabxana və mekteb');
  assert.equal(result.caret, 9);
  assert.equal(result.issues.length, 1);
  assert.equal(result.text.slice(result.issues[0].start, result.issues[0].end), 'mekteb');
});

test('applyFix keeps a wrapping clarity issue with shifted end', () => {
  const text = 'Bu kitabxna böyükdür';
  const clarity = issue({
    start: 0, end: text.length, original: text,
    type: 'clarity', severity: 'suggestion', replacement: null,
  });
  const typo = issue({ start: 3, end: 11, original: 'kitabxna' });
  const result = applyFix(text, [clarity, typo], 1, 'kitabxana');
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].type, 'clarity');
  assert.equal(result.issues[0].original, result.text);
});

test('ignore key hides that instance on re-check, not a different one', () => {
  const text = 'çox çox gözəl, amma çox çox çətin';
  const first = issue({ start: 0, end: 7, original: 'çox çox', type: 'style', replacement: 'çox' });
  const second = issue({ start: 20, end: 27, original: 'çox çox', type: 'style', replacement: 'çox' });
  const ignored = new Set([ignoreKey(text, first)]);
  const kept = filterIgnored(text, [first, second], ignored);
  assert.deepEqual(kept, [second]);
});

test('accept-all only applies safe errors, never style or clarity', () => {
  const text = 'kitabxna çox çox böyükdür';
  const list = [
    issue({ start: 0, end: 8, original: 'kitabxna', replacement: 'kitabxana' }),
    issue({
      start: 9, end: 16, original: 'çox çox', replacement: 'çox',
      type: 'style', severity: 'suggestion',
    }),
    issue({
      start: 0, end: text.length, original: text,
      type: 'clarity', severity: 'suggestion', replacement: null,
    }),
    issue({ start: 17, end: 25, original: 'böyükdür', replacement: 'böyükdür', confidence: 0.5 }),
  ];
  assert.equal(isSafeAutoFix(list[0]), true);
  assert.equal(isSafeAutoFix(list[1]), false);
  assert.equal(isSafeAutoFix(list[3]), false); // low confidence
  const result = acceptAllSafe(text, list);
  assert.equal(result.applied, 1);
  assert.equal(result.text, 'kitabxana çox çox böyükdür');
});

test('panel grouping is in colour order with original indexes', () => {
  const list = [
    issue({ type: 'style' }), issue({ type: 'spelling' }),
    issue({ type: 'clarity' }), issue({ type: 'punctuation' }),
  ];
  const groups = groupIssues(list);
  assert.deepEqual(groups.map((g) => g.color), ['red', 'yellow', 'blue', 'purple']);
  assert.equal(groups[0].entries[0].index, 1);
});

test('next/prev navigation wraps around', () => {
  const list = [issue({}), issue({}), issue({})];
  assert.equal(stepIssueIndex(list, -1, 1), 0);
  assert.equal(stepIssueIndex(list, 2, 1), 0);
  assert.equal(stepIssueIndex(list, 0, -1), 2);
  assert.equal(stepIssueIndex([], 0, 1), -1);
});
