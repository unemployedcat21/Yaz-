// src/layers/rules.js
//
// Step 3: strict, deterministic punctuation rules. No dictionary, no network,
// no guessing — every rule here is mechanical, which is exactly why it can be
// strict about the small marks (commas, dots, spacing) without crying wolf.
//
// Severity policy:
//   * spacing / repeated punctuation / sentence capitalisation -> "error"
//     (there is one correct form and we know it)
//   * comma placement and the missing final period -> "suggestion", never
//     "error". Azerbaijani comma use is partly judgement (README), so we
//     propose and the writer decides.
//
// Guards: URLs and e-mails are never touched (same protection as spelling),
// decimals (3.14) and initials (N. Gəncəvi) are not sentence boundaries, and
// a legit ellipsis ("..." / "…") is preserved.

import { azCapitalize, azLower, iterateWords } from '../core/unicode.js';
import { createIssue } from '../core/issue.js';
import { autoProtectedSpans } from '../core/protected.js';

export const RULE_DEFAULTS = Object.freeze({
  enabled: true,
  spaceBefore: true,
  spaceAfter: true,
  doubleSpace: true,
  repeated: true,
  capitalization: true,
  finalPeriod: true,
  comma: true,
});

/** Words after which a full stop is an abbreviation, not a sentence end. */
const ABBREVIATIONS = new Set([
  'və s', 'məs', 'dr', 'prof', 'akad', 'səh', 'c', 'b', 'e', 'ş', 'k',
  'm', 'n', 't', 'i', 'a', 'red', 'tərc', 'bax', 'qeyd',
]);

/** Conjunctions that Azerbaijani punctuation puts a comma before. */
const COMMA_BEFORE = [
  'amma', 'lakin', 'ancaq', 'halbuki', 'çünki', 'əksinə', 'nəticədə',
  'ona görə', 'buna görə', 'yəni',
];

/** Sentence-opening words that are normally followed by a comma. */
const COMMA_AFTER_OPENERS = [
  'məsələn', 'birincisi', 'ikincisi', 'üçüncüsü', 'nəhayət',
  'ümumiyyətlə', 'təəssüf ki', 'xoşbəxtlikdən', 'doğrusu', 'əslində',
];

function isProtected(start, end, spans) {
  return spans.some((s) => start < s.end && end > s.start);
}

function issue(text, { start, end, replacement, severity = 'error', rule, explanation_az, confidence = 0.97 }) {
  return createIssue({
    start,
    end,
    original: text.slice(start, end),
    suggestions: replacement === null ? [] : [replacement],
    replacement,
    type: 'punctuation',
    severity,
    explanation_az,
    source: 'rules',
    confidence,
    rule,
  });
}

/**
 * Check punctuation rules.
 * @param {string} text NFC-normalised text
 * @param {{rules?:object, skipSpans?:Array<{start:number,end:number}>}} [options]
 * @returns {Array} issues (unmerged; run mergeIssues with spelling output)
 */
export function checkRules(text, options = {}) {
  const cfg = { ...RULE_DEFAULTS, ...(options.rules ?? {}) };
  if (!cfg.enabled || !text || !text.trim()) return [];
  const spans = [...(options.skipSpans ?? []), ...autoProtectedSpans(text)];
  const issues = [];
  const push = (spec) => {
    if (spec.end <= spec.start) return;
    if (text.slice(spec.start, spec.end) === spec.replacement) return;
    if (isProtected(spec.start, spec.end, spans)) return;
    issues.push(issue(text, spec));
  };

  // --- space before punctuation: "salam , dünya" -> "salam, dünya" --------
  if (cfg.spaceBefore) {
    for (const m of text.matchAll(/[^\S\n]+([,.;:!?…)\]}»])/gu)) {
      const start = m.index;
      const end = start + m[0].length;
      // A space before ")" at the start of a line is indentation, not an error.
      if (start === 0 || text[start - 1] === '\n') continue;
      push({
        start, end, replacement: m[1], rule: 'space-before-punctuation',
        explanation_az: 'Durğu işarəsindən əvvəl boşluq qoyulmur.',
      });
    }
  }

  // --- missing space after punctuation: "salam,dünya" ----------------------
  if (cfg.spaceAfter) {
    for (const m of text.matchAll(/([,;:!?])(?=\p{L})/gu)) {
      const at = m.index;
      push({
        start: at, end: at + 2, replacement: `${m[1]} ${text[at + 1]}`,
        rule: 'space-after-punctuation',
        explanation_az: 'Durğu işarəsindən sonra boşluq qoyulur.',
      });
    }
    // Full stop glued to the next word. Decimals (3.14) have digits on both
    // sides and initials/abbreviations are excluded by the checks below.
    for (const m of text.matchAll(/\.(?=\p{L})/gu)) {
      const at = m.index;
      const before = text.slice(0, at);
      const prevWord = before.match(/(\p{L}+)$/u)?.[1] ?? '';
      if (prevWord.length <= 1) continue; // initial: "N.Gəncəvi" is a name
      if (ABBREVIATIONS.has(azLower(prevWord))) continue;
      push({
        start: at, end: at + 2, replacement: `. ${text[at + 1]}`,
        rule: 'space-after-punctuation',
        explanation_az: 'Nöqtədən sonra boşluq qoyulur.',
      });
    }
  }

  // --- double / repeated spaces (not indentation, not blank lines) --------
  if (cfg.doubleSpace) {
    for (const m of text.matchAll(/[^\S\n]{2,}/gu)) {
      const start = m.index;
      if (start === 0 || text[start - 1] === '\n') continue; // indent
      // Trailing spaces at end of a line: flag as removable whitespace.
      const atLineEnd = start + m[0].length >= text.length || text[start + m[0].length] === '\n';
      push({
        start, end: start + m[0].length, replacement: atLineEnd ? '' : ' ',
        rule: 'double-space', confidence: 0.95,
        explanation_az: atLineEnd
          ? 'Sətrin sonunda artıq boşluqlar var.'
          : 'İki söz arasında bir boşluq kifayətdir.',
      });
    }
  }

  // --- repeated punctuation: "!!" -> "!", ".." -> ".", "..." stays --------
  if (cfg.repeated) {
    for (const m of text.matchAll(/([!?])\1+|([,;:])\2+|\.{2,}/gu)) {
      const run = m[0];
      if (run === '...') continue; // legit ellipsis
      const replacement = run.startsWith('.')
        ? (run.length > 3 ? '...' : '.')
        : run[0];
      push({
        start: m.index, end: m.index + run.length, replacement,
        rule: 'repeated-punctuation',
        explanation_az: 'Eyni durğu işarəsi təkrarlanıb.',
      });
    }
  }

  // --- sentence-start capitalisation (Azerbaijani casing: i->İ, ı->I) -----
  if (cfg.capitalization) {
    const words = iterateWords(text);
    for (let i = 0; i < words.length; i += 1) {
      const tok = words[i];
      const first = Array.from(tok.word)[0];
      if (!first || first !== azLower(first) || !/\p{L}/u.test(first)) continue;
      const before = text.slice(0, tok.start);
      const isTextStart = before.trim() === '';
      const afterParagraph = /\n\s*\n\s*[«"“'(]?\s*$/.test(before);
      const afterSentence = /([.!?])["»”')\]]*\s+$/.test(before);
      if (!isTextStart && !afterParagraph && !afterSentence) continue;
      if (afterSentence && !isTextStart && !afterParagraph) {
        // Abbreviation or initial before the stop -> not a sentence boundary.
        const prev = words[i - 1];
        if (prev && (prev.word.length <= 1 || ABBREVIATIONS.has(azLower(prev.word)))) continue;
        if (before.trimEnd().endsWith('...')) continue; // ellipsis = continuation
      }
      const fixed = azCapitalize(tok.word);
      if (fixed === tok.word) continue;
      push({
        start: tok.start, end: tok.end, replacement: fixed,
        rule: 'sentence-capitalization',
        explanation_az: 'Cümlə böyük hərflə başlayır.',
      });
    }
  }

  // --- comma suggestions (suggestion only, never error) --------------------
  if (cfg.comma) {
    const lower = azLower(text);
    for (const conj of COMMA_BEFORE) {
      const re = new RegExp(`(\\p{L})[ \\t]+(${conj.replace(/ /g, '[ \\t]+')})(?=\\s|$)`, 'gu');
      for (const m of lower.matchAll(re)) {
        const conjStart = m.index + m[0].length - conj.length;
        // Already has a comma (or stronger mark) before it? Then leave it.
        const head = text.slice(Math.max(0, m.index - 2), conjStart);
        if (/[,;:—–-]\s*$/.test(head)) continue;
        const original = text.slice(conjStart, conjStart + conj.length);
        push({
          start: conjStart - 1, end: conjStart + conj.length,
          replacement: `, ${original}`, severity: 'suggestion',
          rule: 'comma-before-conjunction', confidence: 0.8,
          explanation_az: `«${conj}» bağlayıcısından əvvəl adətən vergül qoyulur.`,
        });
      }
    }
    for (const opener of COMMA_AFTER_OPENERS) {
      const re = new RegExp(`(^|[.!?]\\s+|\\n\\s*)(${opener.replace(/ /g, '[ \\t]+')})([ \\t]+)(?=\\p{L})`, 'gu');
      for (const m of lower.matchAll(re)) {
        const wordStart = m.index + m[1].length;
        const wordEnd = wordStart + opener.length;
        const original = text.slice(wordStart, wordEnd);
        push({
          start: wordStart, end: wordEnd + m[3].length,
          replacement: `${original}, `, severity: 'suggestion',
          rule: 'comma-after-opener', confidence: 0.75,
          explanation_az: `«${opener}» sözündən sonra adətən vergül qoyulur.`,
        });
      }
    }
  }

  // --- missing final period (suggestion only) ------------------------------
  if (cfg.finalPeriod) {
    const trimmedEnd = text.trimEnd().length;
    const tail = text.slice(0, trimmedEnd);
    const lastPara = tail.split(/\n\s*\n/).pop() ?? '';
    const wordCount = iterateWords(lastPara).length;
    if (wordCount >= 4 && /[\p{L}\p{Nd}]$/u.test(tail)) {
      const words = iterateWords(tail);
      const last = words[words.length - 1];
      if (last) {
        push({
          start: last.start, end: last.end, replacement: `${last.word}.`,
          severity: 'suggestion', rule: 'final-period', confidence: 0.85,
          explanation_az: 'Son cümlənin sonunda nöqtə yoxdur.',
        });
      }
    } else if (wordCount >= 4 && /[,;:]$/.test(tail)) {
      push({
        start: trimmedEnd - 1, end: trimmedEnd, replacement: '.',
        severity: 'suggestion', rule: 'final-period', confidence: 0.8,
        explanation_az: 'Mətn vergül və ya nöqtəli vergüllə bitir. Nöqtə daha uyğundur.',
      });
    }
  }

  return issues;
}
