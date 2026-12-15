// public/editor-core.js
//
// Pure editor logic for the Grammarly-style UI: colours, highlight
// segments, click-to-issue lookup, apply-fix offset shifting, ignore
// keys, accept-all-safety and panel grouping. No DOM in here, so Node
// tests import this exact file (tests/editor.test.js) and the browser
// loads it as a module — one implementation, no drift.

export const TYPE_COLOR = Object.freeze({
  spelling: 'red',
  grammar: 'yellow',
  punctuation: 'yellow',
  style: 'blue',
  clarity: 'purple',
});

export const COLOR_ORDER = Object.freeze(['red', 'yellow', 'blue', 'purple']);

export const COLOR_LABEL_AZ = Object.freeze({
  red: 'Yazılış',
  yellow: 'Durğu və qrammatika',
  blue: 'Üslub — daha yaxşı səslənsin',
  purple: 'Aydınlıq',
});

export function colorForIssue(issue) {
  return TYPE_COLOR[issue?.type] ?? 'red';
}

/** Grandpa mode shows only red + yellow; blue/purple stay hidden. */
export function isVisibleInMode(issue, { grandpa = false } = {}) {
  if (!grandpa) return true;
  const color = colorForIssue(issue);
  return color === 'red' || color === 'yellow';
}

export function visibleIssues(issues, options = {}) {
  return (issues ?? []).filter((issue) => isVisibleInMode(issue, options));
}

/**
 * Identity of one issue instance for the ignore list. Includes a slice of
 * surrounding context so ignoring "çox çox" in one place does not hide a
 * different one later in the book, while a re-check of the same text
 * keeps it hidden.
 */
export function ignoreKey(text, issue) {
  const before = text.slice(Math.max(0, issue.start - 24), issue.start);
  const after = text.slice(issue.end, issue.end + 24);
  return [issue.type, issue.original, issue.replacement ?? '', before, after].join('\u0001');
}

export function filterIgnored(text, issues, ignoredKeys) {
  if (!ignoredKeys || ignoredKeys.size === 0) return [...(issues ?? [])];
  return (issues ?? []).filter((issue) => !ignoredKeys.has(ignoreKey(text, issue)));
}

const COLOR_RANK = { red: 0, yellow: 1, blue: 2, purple: 3 };

/**
 * Split text into render segments at every issue boundary. A segment may
 * carry several issues (a purple clarity sentence wrapping a red typo);
 * `primary` is the issue whose colour the underline shows.
 * @returns {Array<{start:number,end:number,text:string,issueIndexes:number[],primary:number|null}>}
 */
export function buildSegments(text, issues) {
  const list = issues ?? [];
  const points = new Set([0, text.length]);
  for (const issue of list) {
    if (issue.start >= 0 && issue.start <= text.length) points.add(issue.start);
    if (issue.end >= 0 && issue.end <= text.length) points.add(issue.end);
  }
  const sorted = [...points].sort((a, b) => a - b);
  const segments = [];
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const start = sorted[i];
    const end = sorted[i + 1];
    if (end <= start) continue;
    const covering = [];
    list.forEach((issue, index) => {
      if (issue.start <= start && issue.end >= end) covering.push(index);
    });
    let primary = null;
    for (const index of covering) {
      if (primary === null
        || COLOR_RANK[colorForIssue(list[index])] < COLOR_RANK[colorForIssue(list[primary])]) {
        primary = index;
      }
    }
    segments.push({ start, end, text: text.slice(start, end), issueIndexes: covering, primary });
  }
  if (segments.length === 0 && text.length === 0) {
    segments.push({ start: 0, end: 0, text: '', issueIndexes: [], primary: null });
  }
  return segments;
}

/**
 * Which issue did a click at `offset` mean? Smallest non-clarity span
 * containing the offset wins; a clarity sentence is the fallback; a
 * 1-char tolerance covers clicks landing just after a word.
 */
export function issueIndexAtOffset(issues, offset) {
  const list = issues ?? [];
  let best = -1;
  let bestScore = null;
  list.forEach((issue, index) => {
    const inside = offset >= issue.start && offset < issue.end;
    const adjacent = offset === issue.end || offset === issue.start - 1;
    if (!inside && !adjacent) return;
    const score = [
      inside ? 0 : 1,
      issue.type === 'clarity' ? 1 : 0,
      issue.end - issue.start,
    ];
    if (bestScore === null
      || score[0] < bestScore[0]
      || (score[0] === bestScore[0] && score[1] < bestScore[1])
      || (score[0] === bestScore[0] && score[1] === bestScore[1] && score[2] < bestScore[2])) {
      best = index;
      bestScore = score;
    }
  });
  return best;
}

/**
 * Apply one fix. Returns the new text, remaining issues with shifted
 * offsets (issues overlapping the fixed span are dropped — they will be
 * re-found by the next check if still real), and the caret position
 * right after the inserted replacement.
 */
export function applyFix(text, issues, index, replacement) {
  const issue = (issues ?? [])[index];
  if (!issue || replacement === null || replacement === undefined) {
    return { text, issues: [...(issues ?? [])], caret: null };
  }
  const delta = replacement.length - (issue.end - issue.start);
  const nextText = text.slice(0, issue.start) + replacement + text.slice(issue.end);
  const remaining = [];
  (issues ?? []).forEach((other, i) => {
    if (i === index) return;
    if (other.start < issue.end && other.end > issue.start) {
      // Overlapping (e.g. clarity sentence around the fix): keep clarity
      // with its end shifted, drop the rest for the re-check to re-find.
      if (other.type === 'clarity' && other.start <= issue.start && other.end >= issue.end) {
        remaining.push({ ...other, end: other.end + delta, original: nextText.slice(other.start, other.end + delta) });
      }
      return;
    }
    if (other.start >= issue.end) {
      remaining.push({ ...other, start: other.start + delta, end: other.end + delta });
    } else {
      remaining.push(other);
    }
  });
  return { text: nextText, issues: remaining, caret: issue.start + replacement.length };
}

/** Safe for accept-all: real errors with a fix. Style/clarity never. */
export function isSafeAutoFix(issue) {
  return issue
    && issue.severity === 'error'
    && issue.replacement !== null
    && issue.replacement !== undefined
    && (issue.type === 'spelling' || issue.type === 'punctuation' || issue.type === 'grammar')
    && (issue.confidence ?? 0) >= 0.8;
}

/** Apply every safe error fix at once (right to left keeps offsets valid). */
export function acceptAllSafe(text, issues) {
  const sorted = [...(issues ?? [])]
    .filter(isSafeAutoFix)
    .sort((a, b) => b.start - a.start);
  let nextText = text;
  let boundary = Infinity;
  let applied = 0;
  for (const issue of sorted) {
    if (issue.end > boundary) continue;
    nextText = nextText.slice(0, issue.start) + issue.replacement + nextText.slice(issue.end);
    boundary = issue.start;
    applied += 1;
  }
  return { text: nextText, applied };
}

/** Panel grouping: [{color, label, entries: [{issue, index}]}] in colour order. */
export function groupIssues(issues) {
  const groups = new Map(COLOR_ORDER.map((color) => [color, []]));
  (issues ?? []).forEach((issue, index) => {
    groups.get(colorForIssue(issue)).push({ issue, index });
  });
  return COLOR_ORDER
    .filter((color) => groups.get(color).length > 0)
    .map((color) => ({ color, label: COLOR_LABEL_AZ[color], entries: groups.get(color) }));
}

/** Next/prev issue index in reading order, wrapping around. */
export function stepIssueIndex(issues, current, direction) {
  const count = (issues ?? []).length;
  if (count === 0) return -1;
  if (current < 0 || current >= count) return direction >= 0 ? 0 : count - 1;
  return (current + direction + count) % count;
}
