// src/spell/morphology.js
//
// Azerbaijani is agglutinative: a dictionary of headwords never contains every
// surface form. "taksonun", "məşrutiyyətdən", "sinifüstünə" are perfectly good
// Azerbaijani that our word list simply does not enumerate.
//
// Rather than flagging them, we try to *prove* they are well-formed: strip a
// chain of known Azerbaijani suffixes and check whether what remains is a known
// stem. If any stripping path succeeds, the word is accepted and never flagged.
//
// This is a precision mechanism, not a generator: it can only ever accept a
// word that reduces to a dictionary stem. It never proposes new spellings.

import { azLower } from '../core/unicode.js';

/**
 * Suffix inventory, longest first within each group.
 * Covers plural, possessive, case, copula, participle, converb, tense and the
 * most common derivational endings. Vowel-harmony variants are listed
 * explicitly rather than computed, because the harmony rules have exceptions
 * (e.g. -da/-də after voiceless consonants becomes -ta/-tə).
 */
const SUFFIXES = [
  // long, multi-morpheme surfaces seen very often
  'larındakı', 'lərindəki', 'larımızın', 'lərimizin', 'larımızdan', 'lərimizdən',
  'larındakılar', 'lərindəkilər',
  'dakı', 'dəki', 'taki', 'təki',
  'ları', 'ləri', 'ların', 'lərin', 'larda', 'lərdə', 'lardan', 'lərdən',
  'larımız', 'lərimiz', 'larınız', 'ləriniz',
  'mızın', 'mizin', 'muzun', 'müzün', 'nızın', 'nizin', 'nuzun', 'nüzün',
  // plural
  'lar', 'lər',
  // possessive + case combos
  'ımızda', 'imizdə', 'umuzda', 'ümüzdə', 'ınızda', 'inizdə', 'unuzda', 'ünüzdə',
  'ımıza', 'imizə', 'umuzа', 'ümüzə', 'ımızdan', 'imizdən', 'umuzdan', 'ümüzdən',
  'sında', 'sində', 'sunda', 'sündə', 'sından', 'sindən', 'sundan', 'sündən',
  'sına', 'sinə', 'suna', 'sünə', 'sını', 'sini', 'sunu', 'sünü',
  // case
  'nda', 'ndə', 'nta', 'ntə', 'ndan', 'ndən', 'ntan', 'ntən',
  'nın', 'nin', 'nun', 'nün',
  'ya', 'yə', 'yı', 'yi', 'yu', 'yü',
  'da', 'də', 'ta', 'tə', 'dan', 'dən', 'tan', 'tən',
  'ın', 'in', 'un', 'ün',
  'la', 'lə',
  // copula / predicate
  'dır', 'dir', 'dur', 'dür', 'tır', 'tir', 'tur', 'tür',
  'yıq', 'yik', 'yuq', 'yük',
  // verbal nouns, participles, converbs
  'dığı', 'diyi', 'duğu', 'düyü', 'dığın', 'diyin', 'duğun', 'düyün',
  'acaq', 'əcək', 'yacaq', 'yəcək', 'acağı', 'əcəyi',
  'mış', 'miş', 'muş', 'müş', 'mışdır', 'mişdir', 'muşdur', 'müşdür',
  'maq', 'mək', 'maqda', 'məkdə', 'maqdan', 'məkdən', 'maqla', 'məklə',
  'malı', 'məli', 'malıdır', 'məlidir',
  'lıqda', 'likdə', 'luqda', 'lükdə',
  'arkən', 'ərkən', 'yarkən', 'yərkən',
  'araq', 'ərək', 'yaraq', 'yərək',
  'anda', 'əndə', 'yanda', 'yəndə',
  'ır', 'ir', 'ur', 'ür', 'ar', 'ər', 'yır', 'yir', 'yur', 'yür', 'yar', 'yər',
  'dı', 'di', 'du', 'dü', 'tı', 'ti', 'tu', 'tü',
  'ıb', 'ib', 'ub', 'üb', 'yıb', 'yib', 'yub', 'yüb',
  'ıl', 'il', 'ul', 'ül', 'nıl', 'nil', 'nul', 'nül',
  'sın', 'sin', 'sun', 'sün', 'sınlar', 'sinlər',
  'ım', 'im', 'um', 'üm', 'am', 'əm',
  'san', 'sən',
  'sı', 'si', 'su', 'sü',
  'ı', 'i', 'u', 'ü',
  'a', 'ə', 'e',
  'n', 'm', 'q', 'k', 'y', 's',
  // derivational (very common, low risk because a stem must remain)
  'sız', 'siz', 'suz', 'süz', 'lı', 'li', 'lu', 'lü',
  'lıq', 'lik', 'luq', 'lük', 'lığ', 'liy', 'luğ', 'lüy',
  'cı', 'ci', 'cu', 'cü', 'çı', 'çi', 'çu', 'çü',
  'cıq', 'cik', 'cuq', 'cük',
  'kı', 'ki',
  'gilər', 'gil',
];

/** Longest-first, deduped. */
const SUFFIX_LIST = [...new Set(SUFFIXES)].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));

/** Do not strip a suffix if it would leave fewer than this many letters. */
const MIN_STEM = 3;
/** Bounded recursion: at most this many suffixes per word. */
const MAX_STRIP_DEPTH = 3;

/**
 * Is `word` well-formed relative to `dict`?
 *
 * Accepts when the word itself is known, or when some bounded chain of known
 * suffixes reduces it to a known stem.
 *
 * @param {string} word
 * @param {{knows:(w:string)=>boolean}} dict
 * @param {{maxDepth?:number, minStem?:number}} [opts]
 * @returns {boolean}
 */
export function isMorphologicallyValid(word, dict, opts = {}) {
  const maxDepth = opts.maxDepth ?? MAX_STRIP_DEPTH;
  const minStem = opts.minStem ?? MIN_STEM;
  const base = azLower(String(word ?? ''));
  if (!base) return false;
  if (dict.knows(base)) return true;
  if (base.length < minStem + 1) return false;
  return stripSearch(base, dict, 0, maxDepth, minStem);
}

function stripSearch(word, dict, depth, maxDepth, minStem) {
  if (depth >= maxDepth) return false;
  for (const suffix of SUFFIX_LIST) {
    if (suffix.length >= word.length) continue;
    if (!word.endsWith(suffix)) continue;
    const stem = word.slice(0, word.length - suffix.length);
    if (stem.length < minStem) continue;
    if (dict.knows(stem)) return true;
    if (stripSearch(stem, dict, depth + 1, maxDepth, minStem)) return true;
  }
  return false;
}

/** Expose the inventory (tests, docs, debugging). */
export function suffixInventory() {
  return [...SUFFIX_LIST];
}
