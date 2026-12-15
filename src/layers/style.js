// src/layers/style.js
//
// Deterministic "sound better" layer (blue underlines) + clarity warnings
// (purple). This is deliberately small and honest: a handful of mechanical
// patterns we are confident about, always severity "suggestion", never
// auto-applied. It is the placeholder seam for a future LLM style layer —
// that layer will return the same Issue shape with type "style"/"clarity",
// so the editor, colours and popover need no changes when it arrives.

import { azLower, azUpper, iterateWords } from '../core/unicode.js';
import { createIssue } from '../core/issue.js';
import { autoProtectedSpans } from '../core/protected.js';

export const STYLE_DEFAULTS = Object.freeze({
  enabled: true,
  repeatedWord: true,
  wordiness: true,
  longSentence: true,
  longSentenceWords: 32,
});

/** Azerbaijani reduplication that is correct writing, not a stutter. */
const LEGIT_REPEATS = new Set([
  'yavaş', 'tez', 'bir', 'az', 'ayrı', 'başqa', 'növbə', 'addım',
  'gün', 'il', 'yer', 'əl', 'göz', 'söz', 'az-az',
]);

/**
 * Confident wordiness patterns: [phrase, shorter replacement, explanation].
 * Only phrases where the shorter form keeps the meaning in normal prose.
 */
const WORDINESS = [
  ['səbəbindən dolayı', 'səbəbindən', '«Dolayı» burada artıqdır, cümlə onsuz da aydın səslənir.'],
  ['bu səbəbdən dolayı', 'bu səbəbdən', '«Dolayı» burada artıqdır, cümlə onsuz da aydın səslənir.'],
  ['nəticə olaraq', 'nəticədə', 'Daha qısa və təbii səslənir.'],
  ['yenidən təkrar', 'təkrar', '«Yenidən» və «təkrar» eyni mənanı verir, biri kifayətdir.'],
  ['təkrar yenidən', 'təkrar', '«Təkrar» və «yenidən» eyni mənanı verir, biri kifayətdir.'],
  ['ilk öncə', 'əvvəlcə', 'Daha qısa və təbii səslənir.'],
  ['son olaraq', 'nəhayət', 'Daha qısa və təbii səslənir.'],
  ['öz şəxsi', 'şəxsi', '«Öz» burada artıqdır.'],
  ['bir çox sayda', 'çox', 'Daha qısa səslənir.'],
  ['qeyd etmək lazımdır ki', 'qeyd edək ki', 'Daha yığcam səslənir.'],
];

function isProtected(start, end, spans) {
  return spans.some((s) => start < s.end && end > s.start);
}

function preserveCase(original, replacement) {
  const first = Array.from(original)[0] ?? '';
  if (first && first !== azLower(first)) {
    const chars = Array.from(replacement);
    chars[0] = azUpper(chars[0]);
    return chars.join('');
  }
  return replacement;
}

function styleIssue(text, { start, end, replacement, rule, explanation_az, confidence = 0.75, type = 'style' }) {
  return createIssue({
    start,
    end,
    original: text.slice(start, end),
    suggestions: replacement === null ? [] : [replacement],
    replacement,
    type,
    severity: 'suggestion', // style/clarity is judgement, never an error
    explanation_az,
    source: 'style',
    confidence,
    rule,
  });
}

/**
 * @param {string} text NFC-normalised text
 * @param {{style?: object}} [options]
 * @returns {Array} style (blue) + clarity (purple) issues, unmerged
 */
export function checkStyle(text, options = {}) {
  const cfg = { ...STYLE_DEFAULTS, ...(options.style ?? {}) };
  if (!cfg.enabled || !text || !text.trim()) return [];
  const spans = autoProtectedSpans(text);
  const issues = [];
  const push = (spec) => {
    if (spec.end <= spec.start) return;
    if (text.slice(spec.start, spec.end) === spec.replacement) return;
    if (isProtected(spec.start, spec.end, spans)) return;
    issues.push(styleIssue(text, spec));
  };

  // --- repeated word: "çox çox" -> "çox" -----------------------------------
  if (cfg.repeatedWord) {
    const words = iterateWords(text);
    for (let i = 1; i < words.length; i += 1) {
      const prev = words[i - 1];
      const cur = words[i];
      if (azLower(prev.word) !== azLower(cur.word)) continue;
      if (prev.word.length < 2) continue;
      if (LEGIT_REPEATS.has(azLower(prev.word))) continue;
      // Only a plain space between them counts as a stutter; punctuation,
      // a line break or a dash means the writer meant it (dialogue, lists).
      if (!/^[ \t]+$/.test(text.slice(prev.end, cur.start))) continue;
      push({
        start: prev.start, end: cur.end, replacement: prev.word,
        rule: 'repeated-word', confidence: 0.78,
        explanation_az: `«${prev.word}» sözü iki dəfə yazılıb. Biri kifayət ola bilər.`,
      });
    }
  }

  // --- wordiness ------------------------------------------------------------
  if (cfg.wordiness) {
    const lower = azLower(text);
    for (const [phrase, shorter, why] of WORDINESS) {
      let from = 0;
      for (;;) {
        const at = lower.indexOf(phrase, from);
        if (at === -1) break;
        from = at + phrase.length;
        const before = at === 0 ? '' : lower[at - 1];
        const after = lower[at + phrase.length] ?? '';
        if (/\p{L}/u.test(before) || /\p{L}/u.test(after)) continue;
        push({
          start: at, end: at + phrase.length,
          replacement: preserveCase(text.slice(at, at + phrase.length), shorter),
          rule: 'wordiness', confidence: 0.72,
          explanation_az: why,
        });
      }
    }
  }

  // --- very long sentence (clarity, purple, no auto-fix) --------------------
  if (cfg.longSentence) {
    const threshold = Math.max(12, cfg.longSentenceWords || STYLE_DEFAULTS.longSentenceWords);
    for (const sentence of splitSentences(text)) {
      const count = iterateWords(sentence.text).length;
      if (count <= threshold) continue;
      push({
        start: sentence.start, end: sentence.end, replacement: null,
        type: 'clarity', rule: 'long-sentence', confidence: 0.7,
        explanation_az: `Bu cümlə çox uzundur (${count} söz). İki cümləyə bölmək oxunuşu asanlaşdıra bilər.`,
      });
    }
  }

  return issues;
}

/** Sentence spans with offsets; decimals/initials are not boundaries. */
export function splitSentences(text) {
  const out = [];
  const re = /[^.!?…\n]+(?:[.!?…]+["»”')\]]*)?/gu;
  for (const m of text.matchAll(re)) {
    const raw = m[0];
    const trimmedStart = m.index + (raw.length - raw.trimStart().length);
    const trimmedEnd = m.index + raw.trimEnd().length;
    if (trimmedEnd <= trimmedStart) continue;
    out.push({ start: trimmedStart, end: trimmedEnd, text: text.slice(trimmedStart, trimmedEnd) });
  }
  return out;
}
