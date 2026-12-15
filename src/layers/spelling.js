// src/layers/spelling.js
//
// Layer A (offline spelling) + Layer B (special-letter restoration), with the
// personal dictionary (Layer C) applied first so nothing listed there is ever
// flagged.
//
// Suggestion strategy, in priority order:
//   1. Character restoration — the word is correct once special letters are put
//      back ("gozel" → "gözəl"). Exact dictionary hit, so this is cheap and safe.
//   2. Single-edit candidates built from the dictionary's TRY characters
//      (delete / insert / substitute / transpose), ranked by corpus frequency.
//
// False-positive guards (documented in README):
//   * tokens with digits, or shorter than 2 letters, are skipped
//   * ALL-CAPS tokens are treated as acronyms and skipped
//   * a capitalised word is only flagged when we actually have a suggestion for
//     it — otherwise we assume it is a name we simply do not know
//   * words covered by the personal dictionary (single words or phrases),
//     URLs and e-mail addresses are never touched

import { azLower, iterateWords, isApostropheChar, nfc, hasForeignLetters } from '../core/unicode.js';
import { createIssue } from '../core/issue.js';
import { autoProtectedSpans } from '../core/protected.js';
import { restoreMatches, isPlainTyped, matchCaseOf } from '../spell/restore.js';
import { isMorphologicallyValid } from '../spell/morphology.js';

/** Azerbaijani case endings that may follow an apostrophe in a proper name. */
const APOSTROPHE_SUFFIXES = new Set([
  'in', 'ın', 'un', 'ün', 'nin', 'nın', 'nun', 'nün',
  'a', 'ə', 'e', 'ya', 'yə', 'yа',
  'i', 'ı', 'u', 'ü', 'ni', 'nı', 'nu', 'nü',
  'da', 'də', 'dan', 'dən', 'nda', 'ndə', 'ndan', 'ndən',
  'lar', 'lər', 'ları', 'ləri', 'ların', 'lərin',
  'la', 'lə', 'yla', 'ylə',
]);

/** Azerbaijani letters, lowercase only — used when TRY is missing. */
const AZ_LOWER_ALPHABET = 'abcçdeəfgğhxıijkqlmnoöprsştuüvyz';

/**
 * Normalise the dictionary's TRY characters for building edit candidates.
 *
 * The stock az.aff TRY line mixes cases ("aliərQTntımdAsNq..."). Using it
 * verbatim produces garbage substitutions like "hüqüqların" → "hüqUqların",
 * so we keep only Azerbaijani lowercase letters and dedupe.
 */
export function normalizeTryChars(raw) {
  const out = [];
  const seen = new Set();
  for (const ch of String(raw ?? '').toLowerCase()) {
    if (!AZ_LOWER_ALPHABET.includes(ch) || seen.has(ch)) continue;
    seen.add(ch);
    out.push(ch);
  }
  return out.length ? out.join('') : AZ_LOWER_ALPHABET;
}

/** Cache of computed suggestions: unknown-word checks repeat across keystrokes. */
const suggestionCache = new Map();
const SUGGESTION_CACHE_MAX = 20000;

function cacheGet(key) {
  const hit = suggestionCache.get(key);
  if (hit !== undefined) {
    // refresh LRU position
    suggestionCache.delete(key);
    suggestionCache.set(key, hit);
  }
  return hit;
}

function cacheSet(key, value) {
  if (suggestionCache.size >= SUGGESTION_CACHE_MAX) {
    const oldest = suggestionCache.keys().next().value;
    if (oldest !== undefined) suggestionCache.delete(oldest);
  }
  suggestionCache.set(key, value);
  return value;
}

export function clearSuggestionCache() {
  suggestionCache.clear();
}

/** Split a token into the pieces worth checking. */
function splitToken(token) {
  const parts = [];
  let current = '';
  let offset = 0;
  for (const ch of token) {
    if (isApostropheChar(ch)) {
      if (current) parts.push({ text: current, offset });
      parts.push({ apostrophe: true, text: ch, offset });
      current = '';
      offset += 1;
      continue;
    }
    current += ch;
    offset += 1;
  }
  if (current) parts.push({ text: current, offset });
  return parts;
}

/**
 * Generate single-edit candidates for a word and keep the known ones.
 * @param {string} word lowercase word
 * @param {{knows:Function, freqOf:Function}} dict
 * @param {string} tryChars
 */
function editCandidates(word, dict, tryChars) {
  const found = new Map(); // candidate -> distance
  const chars = Array.from(word);
  // tryChars is already normalised to Azerbaijani lowercase letters.
  const tryList = Array.from(normalizeTryChars(tryChars));

  const consider = (candidate) => {
    if (!candidate || candidate === word) return;
    if (candidate.length < 2) return;
    if (found.has(candidate)) return;
    if (dict.knows(candidate)) found.set(candidate, 1);
  };

  // deletions
  for (let i = 0; i < chars.length; i += 1) {
    consider(chars.slice(0, i).join('') + chars.slice(i + 1).join(''));
  }
  // transpositions
  for (let i = 0; i + 1 < chars.length; i += 1) {
    const copy = [...chars];
    [copy[i], copy[i + 1]] = [copy[i + 1], copy[i]];
    consider(copy.join(''));
  }
  // substitutions
  for (let i = 0; i < chars.length; i += 1) {
    for (const ch of tryList) {
      if (ch === chars[i]) continue;
      const copy = [...chars];
      copy[i] = ch;
      consider(copy.join(''));
    }
  }
  // insertions
  for (let i = 0; i <= chars.length; i += 1) {
    for (const ch of tryList) {
      consider(chars.slice(0, i).join('') + ch + chars.slice(i).join(''));
    }
  }
  return [...found.keys()];
}

/**
 * Plain-keyboard digraphs people type for single Azerbaijani letters:
 * "gorushdum" (sh = ş), "chay" (ch = ç), "agha" (gh = ğ). Generate the
 * collapsed variants (bounded) so restoration can then do its exact work.
 */
export function digraphVariants(word) {
  const pairs = [['sh', 'ş'], ['ch', 'ç'], ['gh', 'ğ']];
  let variants = [word];
  for (const [plain, real] of pairs) {
    const next = [];
    for (const v of variants) {
      next.push(v);
      if (v.includes(plain)) next.push(v.split(plain).join(real));
    }
    variants = [...new Set(next)].slice(0, 8);
  }
  return variants.filter((v) => v !== word);
}

/**
 * Rank suggestions for one unknown word.
 * @returns {{suggestions:string[], confidence:number, reason:'restore'|'typo'|'none'}}
 */
function suggestFor(word, dict, tryChars) {
  const key = `${word}\u0000${dict.source ?? ''}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  const lower = azLower(word);

  // 1. special letters typed as plain ASCII
  if (isPlainTyped(lower)) {
    const matches = restoreMatches(lower, dict, { limit: 4 });
    if (matches.length) {
      const suggestions = matches.map((m) => matchCaseOf(word, m.word));
      const result = {
        suggestions,
        confidence: matches.length === 1 ? 0.9 : 0.72,
        reason: 'restore',
      };
      return cacheSet(key, result);
    }
  }

  // 1b. digraph typing ("gorushdum"): collapse sh/ch/gh, then restore.
  if (isPlainTyped(lower)) {
    const found = new Map();
    for (const variant of digraphVariants(lower)) {
      if (dict.knows(variant)) found.set(variant, dict.freqOf(variant));
      for (const m of restoreMatches(variant, dict, { limit: 4 })) {
        if (!found.has(m.word)) found.set(m.word, m.freq);
      }
    }
    if (found.size) {
      const ranked = [...found.entries()].sort((a, b) => b[1] - a[1]);
      return cacheSet(key, {
        suggestions: ranked.slice(0, 4).map(([w]) => matchCaseOf(word, w)),
        confidence: ranked.length === 1 ? 0.88 : 0.72,
        reason: 'restore',
      });
    }
  }

  // 2. ordinary typos
  const candidates = editCandidates(lower, dict, tryChars);
  if (candidates.length) {
    const ranked = candidates
      .map((c) => ({ c, freq: dict.freqOf(c) }))
      .sort((a, b) => b.freq - a.freq || a.c.length - b.c.length || (a.c < b.c ? -1 : 1));
    const topFreq = ranked[0].freq;
    // A frequency-backed candidate is trustworthy; an obscure one is not.
    const result = {
      suggestions: ranked.slice(0, 4).map((x) => matchCaseOf(word, x.c)),
      confidence: topFreq >= 1000 ? 0.82 : topFreq > 0 ? 0.7 : 0.55,
      reason: 'typo',
    };
    return cacheSet(key, result);
  }

  return cacheSet(key, { suggestions: [], confidence: 0.4, reason: 'none' });
}

// URL/e-mail protection lives in core/protected.js (shared with the
// browser bundle); re-exported here for existing imports.
export { autoProtectedSpans };

/**
 * Check spelling.
 *
 * @param {string} text NFC-normalised text
 * @param {object} ctx
 * @param {import('../spell/wordlist.js').WordList} ctx.wordlist
 * @param {import('../spell/personal.js').PersonalDictionary} ctx.personal
 * @param {string} [ctx.tryChars] characters for edit candidates
 * @param {Array<{start:number,end:number}>} [ctx.skipSpans] spans to leave alone
 * @param {Set<string>} [ctx.ignoredWords] words the user muted ("never suggest")
 * @returns {Array} issues
 */
export function checkSpelling(text, ctx) {
  const { wordlist, personal, tryChars, skipSpans = [], ignoredWords } = ctx;
  if (!wordlist || wordlist.size === 0) return [];

  // Hot-reload the personal dictionary on every check (one stat call; the
  // parse only happens when the file's mtime actually changed).
  if (personal && typeof personal.reloadIfChanged === 'function') personal.reloadIfChanged();

  // Never flag inside URLs or e-mail addresses.
  const protectedList = [...skipSpans, ...autoProtectedSpans(text)];

  const issues = [];
  const tokens = iterateWords(text);

  for (const token of tokens) {
    const { word, start, end } = token;
    if (protectedList.some((s) => start >= s.start && end <= s.end)) continue;

    // Digits / mixed alphanumerics (1834-cü, 2021) are out of scope.
    if (/[0-9]/.test(word)) continue;
    if (word.length < 2) continue;

    // Personal dictionary: never flagged.
    if (personal && personal.has(word)) continue;
    if (ignoredWords && ignoredWords.has(azLower(word))) continue;

    // Foreign script (Cyrillic, Arabic, Chinese…) is out of scope for an
    // Azerbaijani-Latin checker. Flagging it would be noise, not help.
    // (Hyphens/apostrophes are ignored by this test, so compounds still count.)
    if (hasForeignLetters(word)) continue;

    // All-caps acronyms are assumed intentional.
    const letters = Array.from(word).filter((c) => /\p{L}/u.test(c));
    if (letters.length >= 2 && letters.every((c) => c === c.toLocaleUpperCase('az') && c !== c.toLocaleLowerCase('az'))) {
      continue;
    }
    const startsUpper = letters.length > 0
      && letters[0] === letters[0].toLocaleUpperCase('az')
      && letters[0] !== letters[0].toLocaleLowerCase('az');

    // --- apostrophe forms: "Nizami'nin" ---------------------------------
    if (word.includes("'") || /[\u2019\u02BC]/.test(word)) {
      const parts = splitToken(word);
      const basePart = parts.find((p) => !p.apostrophe);
      if (basePart && basePart.text) {
        const base = basePart.text;
        const suffix = parts.filter((p) => !p.apostrophe && p !== basePart).map((p) => azLower(p.text)).join('');
        if (wordlist.knows(base) || (personal && personal.has(base))) continue;
        if (suffix && APOSTROPHE_SUFFIXES.has(suffix) && base.length > 2) {
          // Base unknown, suffix is a valid case ending → flag the base only.
          const result = suggestFor(base, wordlist, tryChars);
          if (result.suggestions.length) {
            // Everything after the base (apostrophe + ending) is kept verbatim.
            const rest = word.slice(basePart.text.length);
            const spanStart = start + (basePart.offset ?? 0);
            issues.push(createIssue({
              start: spanStart,
              end: spanStart + base.length,
              original: base,
              suggestions: result.suggestions.map((s) => `${s}${rest}`),
              replacement: `${result.suggestions[0]}${rest}`,
              type: 'spelling',
              severity: 'error',
              explanation_az: 'Bu ad lüğətdə yoxdur. Bəlkə səhv yazılıb?',
              source: result.reason === 'restore' ? 'spell:restore' : 'spell:hunspell',
              confidence: result.confidence,
            }));
          }
        }
        continue;
      }
    }

    // --- hyphenated compounds: "ab-hava" ---------------------------------
    if (word.includes('-')) {
      const parts = word.split('-');
      for (const part of parts) {
        if (part.length < 2) continue;
        if (wordlist.knows(part) || (personal && personal.has(part))) continue;
        const result = suggestFor(part, wordlist, tryChars);
        if (!result.suggestions.length) continue;
        const at = start + word.indexOf(part);
        issues.push(createIssue({
          start: at,
          end: at + part.length,
          original: part,
          suggestions: result.suggestions,
          replacement: result.suggestions[0],
          type: 'spelling',
          severity: 'error',
          explanation_az: 'Bu hissə lüğətdə yoxdur.',
          source: result.reason === 'restore' ? 'spell:restore' : 'spell:hunspell',
          confidence: result.confidence,
        }));
      }
      continue;
    }

    // --- ordinary word ---------------------------------------------------
    if (wordlist.knows(word) || (personal && personal.has(word))) continue;

    // Agglutinative rescue: a known stem plus known suffixes is well-formed
    // Azerbaijani even when the surface form is not in the list.
    if (isMorphologicallyValid(word, wordlist)) continue;

    const result = suggestFor(word, wordlist, tryChars);

    // A capitalised word we cannot explain is assumed to be a name we simply
    // do not have in the dictionary. Only a confident match may flag it.
    if (startsUpper && (!result.suggestions.length || result.confidence < 0.75)) continue;

    const explanation = result.reason === 'restore'
      ? 'Xüsusi hərflər olmadan yazılıb. Bərpa edilmiş variant təklif olunur.'
      : result.reason === 'typo'
        ? 'Bu söz lüğətdə yoxdur. Yaxın variantlar təklif olunur.'
        : 'Bu söz lüğətdə yoxdur.';

    issues.push(createIssue({
      start,
      end,
      original: word,
      suggestions: result.suggestions,
      replacement: result.suggestions.length ? result.suggestions[0] : null,
      type: 'spelling',
      severity: 'error',
      explanation_az: explanation,
      source: result.reason === 'restore' ? 'spell:restore' : 'spell:hunspell',
      confidence: result.confidence,
      meta: result.reason === 'restore' ? { restored: true } : undefined,
    }));
  }

  return issues;
}

/** Exposed for tests: does this word pass the spelling layer? */
export function isWordKnown(word, ctx) {
  const { wordlist, personal } = ctx;
  if (personal && personal.has(word)) return true;
  return Boolean(wordlist && wordlist.knows(nfc(word)));
}
