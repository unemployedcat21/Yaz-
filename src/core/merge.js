// src/core/merge.js
//
// Every layer returns Issues independently and they happily overlap
// (a misspelling inside a punctuation span, a style suggestion wrapping a
// grammar fix). The merger is the single place that resolves that:
//
//   1. drop anything whose span does not match the text (defensive: a buggy
//      or hallucinating layer must never be able to underline the wrong text)
//   2. drop exact duplicates
//   3. greedily keep the highest-ranked issue of each overlapping cluster:
//      errors before suggestions, then layer priority, then confidence,
//      then the earlier and longer span.

import { ISSUE_TYPES, SEVERITIES, coerceIssueToText, issueKey } from './issue.js';

/** Lower number = kept first when two issues overlap. */
const SEVERITY_RANK = { error: 0, suggestion: 1 };

/** Spelling and grammar are treated as more essential than style. */
const TYPE_RANK = {
  spelling: 0,
  grammar: 1,
  punctuation: 2,
  style: 3,
  clarity: 4,
};

function rankOf(issue) {
  return [
    SEVERITY_RANK[issue.severity] ?? 9,
    TYPE_RANK[issue.type] ?? 9,
    -issue.confidence,
    issue.start,
    -(issue.end - issue.start),
  ];
}

function compareRank(a, b) {
  const ra = rankOf(a);
  const rb = rankOf(b);
  for (let i = 0; i < ra.length; i += 1) {
    if (ra[i] !== rb[i]) return ra[i] - rb[i];
  }
  return 0;
}

export function spansOverlap(a, b) {
  return a.start < b.end && b.start < a.end;
}

/**
 * @param {Array} issues  raw issues from any number of layers
 * @param {{text?: string, keepInvalid?: boolean}} [options]
 *   `text` — when given, every issue is verified against it and invalid ones dropped.
 *   `keepInvalid` — testing/debug only: keep issues that fail verification.
 * @returns {Array} merged issues, sorted by position
 */
export function mergeIssues(issues, options = {}) {
  const { text, keepInvalid = false } = options;

  // 1. verify + dedupe
  const seen = new Set();
  const candidates = [];
  for (const raw of issues ?? []) {
    if (!raw) continue;
    const issue = text === undefined ? raw : coerceIssueToText(raw, text);
    if (!issue) {
      if (keepInvalid) candidates.push(raw);
      continue;
    }
    if (!ISSUE_TYPES.includes(issue.type) || !SEVERITIES.includes(issue.severity)) continue;
    const key = issueKey(issue);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(issue);
  }

  // 2. greedy overlap resolution in rank order
  const ordered = [...candidates].sort(compareRank);
  const kept = [];
  for (const issue of ordered) {
    // Clarity spans a whole sentence, so it may coexist with the small
    // fixes inside it (the editor renders both underlines). Two clarity
    // issues still clash with each other.
    const clash = kept.find((k) => spansOverlap(k, issue)
      && (k.type === 'clarity') === (issue.type === 'clarity'));
    if (clash) continue;
    kept.push(issue);
  }

  // 3. present in reading order
  kept.sort((a, b) => a.start - b.start || a.end - b.end);
  return kept;
}

/** Counts per type for the UI counters. */
export function countByType(issues) {
  const counts = { spelling: 0, grammar: 0, punctuation: 0, style: 0, clarity: 0 };
  for (const issue of issues) {
    if (counts[issue.type] !== undefined) counts[issue.type] += 1;
  }
  return counts;
}

/**
 * Filter by the UI's show/hide switches and the CLI's --ignore-type.
 * @param {Array} issues
 * @param {{types?: string[], ignoredTypes?: string[], severities?: string[]}} filters
 */
export function filterIssues(issues, filters = {}) {
  const { types, ignoredTypes = [], severities } = filters;
  return issues.filter((issue) => {
    if (types && !types.includes(issue.type)) return false;
    if (ignoredTypes.includes(issue.type)) return false;
    if (severities && !severities.includes(issue.severity)) return false;
    return true;
  });
}

/**
 * Apply non-overlapping replacements to produce clean text.
 * Issues must already be merged; we still guard against overlaps.
 */
export function applyIssues(text, issues) {
  const sorted = [...issues].sort((a, b) => b.start - a.start);
  let out = text;
  let boundary = Infinity;
  for (const issue of sorted) {
    if (issue.replacement === null || issue.replacement === undefined) continue;
    if (issue.end > boundary) continue; // would overlap an already applied fix
    out = out.slice(0, issue.start) + issue.replacement + out.slice(issue.end);
    boundary = issue.start;
  }
  return out;
}
