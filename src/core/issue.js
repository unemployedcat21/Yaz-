// src/core/issue.js
//
// The one shape every checking layer returns.
//
// {
//   start, end,                 // UTF-16 offsets into the checked text
//   original,                   // exact substring inside [start, end)
//   suggestions: string[],      // ranked, best first
//   replacement,                // what "click to fix" applies ('' = delete)
//   type,                       // spelling | grammar | punctuation | style | clarity
//   severity,                   // error | suggestion
//   explanation_az,             // short Azerbaijani explanation
//   source,                     // which layer produced it
//   confidence                  // 0..1
// }
//
// Extra optional fields are allowed (`rule`, `meta`) and travel through the
// API untouched, but nothing may depend on them for correctness.

import { nfc, azLower, squashWhitespace } from './unicode.js';

export const ISSUE_TYPES = Object.freeze(['spelling', 'grammar', 'punctuation', 'style', 'clarity']);
export const SEVERITIES = Object.freeze(['error', 'suggestion']);

/** Suggestions below this confidence get a "not sure" label in the UI. */
export const LOW_CONFIDENCE_THRESHOLD = 0.6;

/** Grammarly-style colours: red spelling, yellow punctuation/grammar,
 * blue style ("sound better"), purple clarity. */
export const TYPE_COLOR = Object.freeze({
  spelling: 'red',
  grammar: 'yellow',
  punctuation: 'yellow',
  style: 'blue',
  clarity: 'purple',
});

export class IssueError extends Error {
  constructor(message) {
    super(message);
    this.name = 'IssueError';
  }
}

/**
 * Build a validated Issue. Throws IssueError on programmer error, because a
 * malformed issue is a bug — never something to show the user.
 */
export function createIssue(input) {
  if (!input || typeof input !== 'object') throw new IssueError('issue must be an object');
  const {
    start,
    end,
    original,
    suggestions = [],
    replacement,
    type,
    severity,
    explanation_az: explanationAz,
    source,
    confidence = 0.5,
    rule,
    meta,
  } = input;

  if (!Number.isInteger(start) || !Number.isInteger(end)) {
    throw new IssueError(`start/end must be integers (got ${start}/${end})`);
  }
  if (end <= start) throw new IssueError(`empty or inverted span ${start}..${end}`);
  if (typeof original !== 'string') throw new IssueError('original must be a string');
  if (!ISSUE_TYPES.includes(type)) throw new IssueError(`unknown issue type: ${type}`);
  if (!SEVERITIES.includes(severity)) throw new IssueError(`unknown severity: ${severity}`);
  if (typeof explanationAz !== 'string' || !explanationAz.trim()) {
    throw new IssueError('explanation_az is required');
  }
  if (typeof source !== 'string' || !source.trim()) throw new IssueError('source is required');
  if (typeof confidence !== 'number' || Number.isNaN(confidence)) {
    throw new IssueError('confidence must be a number');
  }

  const normalizedSuggestions = normalizeSuggestions(suggestions, original);
  let replacementValue = replacement;
  if (replacementValue === undefined) {
    replacementValue = normalizedSuggestions.length ? normalizedSuggestions[0] : null;
  }
  if (replacementValue !== null && typeof replacementValue !== 'string') {
    throw new IssueError('replacement must be a string or null');
  }

  return {
    start,
    end,
    original,
    suggestions: normalizedSuggestions,
    replacement: replacementValue,
    type,
    severity,
    explanation_az: explanationAz.trim(),
    source,
    confidence: clamp01(confidence),
    ...(rule ? { rule } : {}),
    ...(meta ? { meta } : {}),
  };
}

function clamp01(n) {
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

/** Dedupe, drop empties and no-op suggestions, keep order, cap the list. */
export function normalizeSuggestions(list, original) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const value = raw.trim();
    if (!value) continue;
    if (value === original) continue;
    const key = value;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= 8) break;
  }
  return out;
}

/** True when the span actually matches the text it claims to cover. */
export function issueMatchesText(issue, text) {
  if (!text || typeof text !== 'string') return false;
  if (issue.start < 0 || issue.end > text.length) return false;
  return text.slice(issue.start, issue.end) === issue.original;
}

/**
 * Verify the issue against the text and re-normalise `original` to NFC.
 * Returns a corrected copy, or null if the span is bogus.
 */
export function coerceIssueToText(issue, text) {
  if (!text) return null;
  if (issue.start < 0 || issue.end > text.length || issue.end <= issue.start) return null;
  const actual = text.slice(issue.start, issue.end);
  if (actual !== issue.original) return null;
  return { ...issue, original: nfc(actual) };
}

export function isLowConfidence(issue) {
  return issue.confidence < LOW_CONFIDENCE_THRESHOLD;
}

export function typeColor(issue) {
  return TYPE_COLOR[issue.type] ?? 'red';
}

/** CSS class list for one issue (used by the web UI). */
export function issueClasses(issue) {
  const classes = [`yz-${issue.type}`, `yz-${issue.severity}`];
  if (isLowConfidence(issue)) classes.push('yz-unsure');
  return classes.join(' ');
}

/** Human label used in the hover card header. */
export function issueLabel(issue) {
  const typeLabel = {
    spelling: 'Yazılış',
    grammar: 'Qrammatika',
    punctuation: 'Durğu işarəsi',
    style: 'Üslub',
    clarity: 'Aydınlıq',
  }[issue.type] ?? issue.type;
  const severityLabel = issue.severity === 'error' ? 'səhv' : 'təklif';
  return `${typeLabel} · ${severityLabel}`;
}

/** Deterministic sort key: errors first, then by position. */
export function compareIssues(a, b) {
  if (a.start !== b.start) return a.start - b.start;
  if (a.end !== b.end) return a.end - b.end;
  const sev = SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity);
  if (sev !== 0) return sev;
  return azLower(a.source).localeCompare(azLower(b.source));
}

/** Quick equality on the parts that define "the same issue". */
export function issueKey(issue) {
  return `${issue.start}:${issue.end}:${issue.type}:${squashWhitespace(issue.replacement ?? '')}`;
}
