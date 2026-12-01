// src/core/unicode.js
//
// Unicode + Azerbaijani-locale helpers. Everything else in the project goes
// through here so that casing and normalisation behave identically in the
// browser, the CLI and the tests.
//
// Decisions that matter (also covered by tests/unicode.test.js):
//   * All text is handled NFC-normalised.
//   * Casing is Azerbaijani: i -> İ, ı -> I (and back: I -> ı, İ -> i).
//     We do NOT rely on toLocaleUpperCase('az') because Node can be built with
//     small-ICU, where locale data may be missing.
//   * Offsets we report are offsets into the NFC-normalised string. When the
//     caller needs offsets into the *original* string (e.g. a file that
//     contained decomposed characters), use normalizeNfc()'s index map.

/** Azerbaijani Latin alphabet in official order, lowercase. 32 letters. */
const AZ_ALPHABET_PAIRS = [
  ['a', 'A'], ['b', 'B'], ['c', 'C'], ['ç', 'Ç'], ['d', 'D'], ['e', 'E'],
  ['ə', 'Ə'], ['f', 'F'], ['g', 'G'], ['ğ', 'Ğ'], ['h', 'H'], ['x', 'X'],
  ['ı', 'I'], ['i', 'İ'], ['j', 'J'], ['k', 'K'], ['q', 'Q'], ['l', 'L'],
  ['m', 'M'], ['n', 'N'], ['o', 'O'], ['ö', 'Ö'], ['p', 'P'], ['r', 'R'],
  ['s', 'S'], ['ş', 'Ş'], ['t', 'T'], ['u', 'U'], ['ü', 'Ü'], ['v', 'V'],
  ['y', 'Y'], ['z', 'Z'],
];

export const AZ_LOWER_LETTERS = AZ_ALPHABET_PAIRS.map(([lower]) => lower).join('');
export const AZ_UPPER_LETTERS = AZ_ALPHABET_PAIRS.map(([, upper]) => upper).join('');

const LOWER_TO_UPPER = new Map(AZ_ALPHABET_PAIRS);
const UPPER_TO_LOWER = new Map(AZ_ALPHABET_PAIRS.map(([lower, upper]) => [upper, lower]));

/** Explicit Azerbaijani lowercase set (for character restoration + tests). */
const AZ_LOWER_SET = new Set(AZ_LOWER_LETTERS);
const AZ_UPPER_SET = new Set(AZ_UPPER_LETTERS);

/** Apostrophe-ish characters that appear inside Azerbaijani words/names. */
export const APOSTROPHES = "'\u2019\u02BC\u0060";

/** Hyphen-ish characters that can join word parts (ab-hava, sosial-iqtisadi). */
export const HYPHENS = '-\u2010\u2011';

const COMBINING_RE = /^\p{M}$/u;
const WORD_CHAR_RE = /[\p{L}\p{M}\p{Nd}]/u;

/** True for letters used by the Azerbaijani Latin alphabet (either case). */
export function isAzLetter(ch) {
  return AZ_LOWER_SET.has(ch) || AZ_UPPER_SET.has(ch);
}

/** True if the whole string consists of Azerbaijani letters only. */
export function isAzWord(s) {
  if (!s) return false;
  for (const ch of s) if (!AZ_LOWER_SET.has(azLower(ch))) return false;
  return true;
}

/**
 * Does the word contain any letter that is NOT in the Azerbaijani Latin
 * alphabet? Hyphens, apostrophes and digits are ignored.
 *
 * Used to skip foreign-script words (Cyrillic, Arabic, CJK) instead of
 * flagging them — an Azerbaijani checker has nothing useful to say about them.
 * Note this is deliberately different from `isAzWord`, which rejects joiners.
 */
export function hasForeignLetters(s) {
  if (!s) return false;
  for (const ch of s) {
    if (!/\p{L}/u.test(ch)) continue;
    if (!AZ_LOWER_SET.has(azLower(ch))) return true;
  }
  return false;
}

/** Uppercase with Azerbaijani rules: i -> İ, ı -> I. */
export function azUpper(s) {
  if (typeof s !== 'string') return '';
  let out = '';
  for (const ch of s) {
    const mapped = LOWER_TO_UPPER.get(ch);
    out += mapped === undefined ? ch.toUpperCase() : mapped;
  }
  return out;
}

/** Lowercase with Azerbaijani rules: I -> ı, İ -> i. */
export function azLower(s) {
  if (typeof s !== 'string') return '';
  let out = '';
  for (const ch of s) {
    const mapped = UPPER_TO_LOWER.get(ch);
    out += mapped === undefined ? ch.toLowerCase() : mapped;
  }
  return out;
}

/**
 * Capitalise the first letter of a word using Azerbaijani casing, leaving the
 * rest of the string untouched (callers decide whether to lowercase the tail).
 */
export function azCapitalize(s) {
  if (!s) return s;
  const chars = Array.from(s);
  return azUpper(chars[0]) + chars.slice(1).join('');
}

/** Sentence-style capitalisation: first letter up, remainder lowercase (az). */
export function azSentenceCase(s) {
  if (!s) return s;
  const chars = Array.from(azLower(s));
  return azUpper(chars[0]) + chars.slice(1).join('');
}

/**
 * Normalise to NFC.
 * @param {string} s
 * @returns {string}
 */
export function nfc(s) {
  return typeof s === 'string' ? s.normalize('NFC') : '';
}

function isCombiningCodePoint(cp) {
  if (cp >= 0x0300 && cp <= 0x036f) return true; // common combining marks
  if (cp >= 0x1ab0 && cp <= 0x1aff) return true;
  if (cp >= 0x1dc0 && cp <= 0x1dff) return true;
  if (cp >= 0x20d0 && cp <= 0x20f0) return true;
  if (cp >= 0xfe20 && cp <= 0xfe2f) return true;
  // Hangul medial/final jamo compose into syllables
  if (cp >= 0x1160 && cp <= 0x11ff) return true;
  return false;
}

/**
 * NFC-normalise while keeping a map back to the original string.
 *
 * Composition only ever merges a base character with the combining marks that
 * follow it, so we group "base + marks" clusters, normalise each cluster, and
 * remember which original index each output UTF-16 unit came from.
 *
 * @param {string} input
 * @returns {{ text: string, startOfSource: number[], endOfSource: number[] }}
 *   For every UTF-16 unit of `text`, `startOfSource`/`endOfSource` give the
 *   original range it came from.
 */
export function normalizeNfc(input) {
  const src = typeof input === 'string' ? input : '';
  const out = [];
  const startOfSource = [];
  const endOfSource = [];
  let i = 0;
  while (i < src.length) {
    const cp = src.codePointAt(i);
    const cpLen = cp > 0xffff ? 2 : 1;
    let clusterEnd = i + cpLen;
    while (clusterEnd < src.length) {
      const nextCp = src.codePointAt(clusterEnd);
      if (!isCombiningCodePoint(nextCp)) break;
      clusterEnd += nextCp > 0xffff ? 2 : 1;
    }
    const cluster = src.slice(i, clusterEnd);
    const normalized = cluster.normalize('NFC');
    for (let k = 0; k < normalized.length; k += 1) {
      out.push(normalized[k]);
      startOfSource.push(i);
      endOfSource.push(clusterEnd);
    }
    i = clusterEnd;
  }
  return { text: out.join(''), startOfSource, endOfSource };
}

/**
 * Map a range in normalised text back to the original string.
 * @param {{startOfSource:number[], endOfSource:number[]}} map
 */
export function mapRangeToOriginal(map, start, end) {
  if (!map || !map.startOfSource.length || end <= start) return { start, end };
  const s = map.startOfSource[Math.min(start, map.startOfSource.length - 1)];
  const e = map.endOfSource[Math.min(Math.max(end - 1, 0), map.endOfSource.length - 1)];
  return { start: s, end: e };
}

/** Collapse runs of whitespace to a single space and trim. */
export function squashWhitespace(s) {
  return String(s ?? '').replace(/[\s\u00a0]+/g, ' ').trim();
}

/** Is `ch` something we consider part of a word (letter, mark, digit)? */
export function isWordChar(ch) {
  if (!ch) return false;
  return WORD_CHAR_RE.test(ch);
}

export function isApostropheChar(ch) {
  return APOSTROPHES.includes(ch);
}

export function isHyphenChar(ch) {
  return HYPHENS.includes(ch);
}

/** Replace curly apostrophes/quotes with ASCII ones (used for comparisons). */
export function asciiApostrophes(s) {
  return String(s ?? '').replace(/[\u2018\u2019\u02BC\u0060]/g, "'");
}

/**
 * Iterate word-like tokens with offsets.
 *
 * A token is a run of letters/marks/digits, plus apostrophes and hyphens that
 * sit *between* two such characters ("ab-hava", "Nizami'nin"). Leading and
 * trailing joiners are left out of the token.
 *
 * @param {string} text NFC-normalised text
 * @returns {Array<{word:string,start:number,end:number}>}
 */
export function iterateWords(text) {
  const tokens = [];
  if (!text) return tokens;
  const chars = Array.from(text);
  // Build a UTF-16 index for every code point so offsets stay correct.
  let offset = 0;
  const points = chars.map((ch) => {
    const at = offset;
    offset += ch.length;
    return { ch, at };
  });

  let i = 0;
  while (i < points.length) {
    if (!isWordChar(points[i].ch)) {
      i += 1;
      continue;
    }
    let j = i;
    let lastContent = i;
    while (j < points.length) {
      const { ch } = points[j];
      if (isWordChar(ch)) {
        lastContent = j;
        j += 1;
        continue;
      }
      // Allow a single joiner if the next char continues the word.
      if ((isApostropheChar(ch) || isHyphenChar(ch)) && j + 1 < points.length && isWordChar(points[j + 1].ch)) {
        j += 1;
        continue;
      }
      break;
    }
    const start = points[i].at;
    const endPoint = points[lastContent];
    const end = endPoint.at + endPoint.ch.length;
    const word = text.slice(start, end);
    if (word) tokens.push({ word, start, end });
    i = lastContent + 1;
  }
  return tokens;
}

/** Count words the same way iterateWords tokenises. */
export function countWords(text) {
  return iterateWords(nfc(String(text ?? ''))).length;
}

/**
 * 1-based line and column for a UTF-16 offset.
 * Columns count characters (code points), which is what editors show.
 */
export function lineColAtIndex(text, index) {
  const clamped = Math.max(0, Math.min(index, text.length));
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < clamped; i += 1) {
    if (text[i] === '\n') {
      line += 1;
      lineStart = i + 1;
    }
  }
  const col = Array.from(text.slice(lineStart, clamped)).length + 1;
  return { line, col };
}

/** Split text into lines, keeping each line's start offset. */
export function splitLines(text) {
  const lines = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') {
      lines.push({ text: text.slice(start, i), start, end: i });
      start = i + 1;
    }
  }
  lines.push({ text: text.slice(start), start, end: text.length });
  return lines;
}

/**
 * Character restoration map: which Azerbaijani letters a "plain" ASCII letter
 * could stand for when someone typed without special letters.
 * The first element is the plain letter itself (so ordering is plain-first).
 */
export const RESTORE_MAP = {
  e: ['e', 'ə'],
  i: ['i', 'ı'],
  o: ['o', 'ö'],
  u: ['u', 'ü'],
  c: ['c', 'ç'],
  s: ['s', 'ş'],
  g: ['g', 'ğ'],
};

/** Reverse direction: special letter -> the plain letters used to type it. */
export const PLAIN_OF = {
  ə: 'e', ı: 'i', ö: 'o', ü: 'u', ç: 'c', ş: 's', ğ: 'g',
};

/**
 * Convert special Azerbaijani letters to their plain ASCII stand-ins.
 * "ə" -> "e", "ı" -> "i", "ş" -> "s", and so on. Used to compare typed-without-
 * special-letters text against a proper dictionary form.
 */
export function toPlainLetters(s) {
  let out = '';
  for (const ch of azLower(String(s ?? ''))) out += PLAIN_OF[ch] ?? ch;
  return out;
}
