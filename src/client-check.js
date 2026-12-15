// src/client-check.js
//
// The on-device check for the PWA / Android shell, where there is no Node
// server. Everything here is pure JS, so it runs identically in the
// browser: strict punctuation rules + deterministic style + spelling
// against the compact on-device dictionary (src/spell/compact-dict.js,
// generated at build:web time, well under 1 MB). The same spelling layer
// as the server is reused — character restoration, edit-distance
// suggestions ranked by frequency, morphology rescue, name protection —
// only the dictionary is smaller than the server's 1.74M-form wordlist.
// AZLEKS still needs the server/network and is never faked; the UI
// labels the mode honestly. If the dictionary asset fails to load, the
// check degrades to punctuation + style and says so.
//
// scripts/build-web.mjs copies this file plus its import chain into
// public/lib/ (same relative layout), so imports below resolve both in
// the repo (tests) and in the browser bundle.

import { nfc, azLower } from './core/unicode.js';
import { mergeIssues, countByType } from './core/merge.js';
import { checkRules } from './layers/rules.js';
import { checkStyle } from './layers/style.js';
import { checkSpelling } from './layers/spelling.js';

/** Personal dictionary adapter: a plain word list (localStorage in UI). */
export function personalFromWords(words) {
  const set = new Set([...(words ?? [])].map((w) => azLower(String(w).trim())).filter(Boolean));
  return {
    has: (word) => set.has(azLower(String(word ?? '').trim())),
    size: set.size,
  };
}

/**
 * On-device check, same result shape as checkLocal() in src/check.js
 * minus AZLEKS enrichment.
 * @param {string} rawText
 * @param {{dictionary?: object, personalWords?: Iterable<string>,
 *          rules?: object, style?: object}} [options]
 *   dictionary: CompactDictionary (knows/freqOf/size/source). Without it,
 *   spelling is skipped and mode is 'rules-only'.
 */
export function checkOnDevice(rawText, options = {}) {
  const text = nfc(String(rawText ?? ''));
  const dictionary = options.dictionary ?? null;
  const spelling = dictionary && dictionary.size > 0
    ? checkSpelling(text, {
      wordlist: dictionary,
      personal: personalFromWords(options.personalWords),
    })
    : [];
  const issues = mergeIssues([
    ...spelling,
    ...checkRules(text, { rules: options.rules }),
    ...checkStyle(text, { style: options.style }),
  ], { text });
  return {
    text,
    issues,
    counts: countByType(issues),
    mode: dictionary && dictionary.size > 0 ? 'on-device' : 'rules-only',
    dictionary: dictionary
      ? {
        degraded: false,
        compact: true,
        size: dictionary.size,
        source: dictionary.source ?? 'az-compact.txt',
      }
      : { degraded: true, size: 0, source: 'none' },
    enrichable: 0,
  };
}

/**
 * Punctuation + style only (dictionary not loaded yet / failed to load).
 * Kept for the honest degraded path and existing tests.
 */
export function checkRulesOnly(rawText, options = {}) {
  return checkOnDevice(rawText, { ...options, dictionary: null });
}
