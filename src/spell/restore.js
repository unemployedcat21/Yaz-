// src/spell/restore.js
//
// Layer B — character restoration.
//
// A lot of Azerbaijani gets typed without the special letters, because the
// keyboard is set to English: "gozel" for "gözəl", "mekteb" for "məktəb",
// "qizil" for "qızıl". There are only seven ambiguous letters, so instead of
// guessing with edit distance we enumerate *all* plausible restorations and ask
// the dictionary. That is exact, fast and never invents a word.
//
// Ambiguity groups (plain letter → possible real letters):
//   e → e | ə      i → i | ı      o → o | ö      u → u | ü
//   c → c | ç      s → s | ş      g → g | ğ
//
// Combinations are capped (MAX_COMBOS) so a pathological word cannot blow up;
// the cap only rejects words with >6 ambiguous letters, which is already far
// past the point where the suggestion would be trustworthy.

import { azLower, nfc, asciiApostrophes, RESTORE_MAP, toPlainLetters } from '../core/unicode.js';

export const MAX_COMBOS = 64;

/** Plain ASCII stand-ins that could each stand for two real letters. */
const AMBIGUOUS = Object.keys(RESTORE_MAP); // ['e','i','o','u','c','s','g']

/**
 * Count how many distinct restorations a plain string has.
 * (2 ^ number of ambiguous letters, capped.)
 */
export function comboCount(plain) {
  let n = 0;
  for (const ch of plain) if (AMBIGUOUS.includes(ch)) n += 1;
  return n > 6 ? Infinity : 2 ** n;
}

/**
 * Enumerate every restoration of `word` that uses real special letters.
 *
 * Only letters inside `RESTORE_MAP` are varied; everything else (including
 * other Azerbaijani letters such as ə, ş, ğ, ç, ö, ü, ı already present) is
 * left alone. The input's own form is included last so callers can tell
 * "already correct" from "restored".
 *
 * @param {string} word
 * @param {{max?:number}} [opts]
 * @returns {string[]} candidate restorations, in enumeration order
 */
export function restoreCandidates(word, opts = {}) {
  const max = opts.max ?? MAX_COMBOS;
  const base = azLower(asciiApostrophes(nfc(String(word ?? ''))));
  if (!base) return [];

  // Positions of plain ambiguous letters.
  const positions = [];
  for (let i = 0; i < base.length; i += 1) {
    if (AMBIGUOUS.includes(base[i])) positions.push(i);
  }
  if (!positions.length) return [];
  if (2 ** positions.length > max) return [];

  const chars = Array.from(base);
  // NOTE: `positions` index UTF-16 units; Azerbaijani letters are all BMP so
  // this matches `chars` indices for our alphabet. Guard anyway.
  if (chars.length !== base.length) return [];

  const results = [];
  const total = 2 ** positions.length;
  for (let mask = 0; mask < total; mask += 1) {
    const copy = [...chars];
    let bit = 0;
    for (const pos of positions) {
      const options = RESTORE_MAP[copy[pos]] ?? [copy[pos]];
      const pick = (mask >> bit) & 1;
      copy[pos] = options[Math.min(pick, options.length - 1)];
      bit += 1;
    }
    results.push(copy.join(''));
  }
  return results;
}

/**
 * Find the best dictionary match for a word typed without special letters.
 *
 * Ranking: prefer the restoration that (a) is known, then (b) has the highest
 * corpus frequency, then (c) changes the fewest letters, then (d) is shortest.
 *
 * @param {string} word
 * @param {{knows:(w:string)=>boolean, freqOf:(w:string)=>number}} dict
 * @param {{max?:number, limit?:number}} [opts]
 * @returns {Array<{word:string, score:number, changed:number, freq:number}>}
 */
export function restoreMatches(word, dict, opts = {}) {
  const limit = opts.limit ?? 5;
  const original = azLower(asciiApostrophes(nfc(String(word ?? ''))));
  const plain = toPlainLetters(original);
  // Nothing to do if the word already uses special letters we would vary.
  const candidates = restoreCandidates(word, opts);
  if (!candidates.length) return [];

  const scored = [];
  for (const candidate of candidates) {
    if (candidate === original) continue;
    if (!dict.knows(candidate)) continue;
    let changed = 0;
    for (let i = 0; i < candidate.length; i += 1) if (candidate[i] !== original[i]) changed += 1;
    const freq = dict.freqOf(candidate);
    scored.push({ word: candidate, changed, freq, plain });
  }

  scored.sort((a, b) => {
    if (b.freq !== a.freq) return b.freq - a.freq;
    if (a.changed !== b.changed) return a.changed - b.changed;
    if (a.word.length !== b.word.length) return a.word.length - b.word.length;
    return a.word < b.word ? -1 : 1;
  });

  // De-duplicate words that tie on everything.
  const seen = new Set();
  const out = [];
  for (const item of scored) {
    if (seen.has(item.word)) continue;
    seen.add(item.word);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

/** Does this word consist only of plain stand-ins (no special letters)? */
export function isPlainTyped(word) {
  const lower = azLower(String(word ?? ''));
  if (!lower) return false;
  for (const ch of lower) {
    if (AMBIGUOUS.includes(ch)) continue;
    if ('əıöüçşğ'.includes(ch)) return false; // already uses special letters
    if (!/[a-z]/.test(ch) && ch !== '-' && ch !== "'") return false;
  }
  return true;
}

/** Restore casing to match the input (all-caps / Capitalised / lower). */
export function matchCaseOf(original, candidate) {
  if (!original || !candidate) return candidate;
  const letters = Array.from(original).filter((c) => /\p{L}/u.test(c));
  if (!letters.length) return candidate;
  const upper = letters.filter((c) => c === c.toLocaleUpperCase('az') && c !== c.toLocaleLowerCase('az'));
  if (upper.length === letters.length) {
    // ALL CAPS
    let out = '';
    for (const ch of candidate) out += ch === ch.toLocaleLowerCase('az') && ch !== ch.toLocaleUpperCase('az') ? ch.toLocaleUpperCase('az') : ch;
    return out;
  }
  const first = Array.from(original)[0];
  if (first && first === first.toLocaleUpperCase('az') && first !== first.toLocaleLowerCase('az')) {
    const chars = Array.from(candidate);
    return chars[0].toLocaleUpperCase('az') + chars.slice(1).join('');
  }
  return candidate;
}
