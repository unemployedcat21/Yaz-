// src/spell/wordlist.js
//
// Loads the merged offline word list built by scripts/build-wordlist.mjs.
//
// Design note (why this is not a `Set<string>`):
// The merged list has ~1.7 million Azerbaijani word forms. As a JS Set of
// strings that costs ~450 MB resident — too much next to Electron-grade
// browsers on an 8 GB Windows laptop. Instead we keep the file as one
// Buffer and a Uint32Array of line offsets, and binary-search it by UTF-8
// bytes. Same list, ~150 MB total process footprint, and a lookup costs
// ~2.7 µs (measured), which is far below anything the UI can notice.
//
// Frequencies live in a separate TSV and are loaded into a Map (80k rows);
// they only rank suggestions, so they are cheap to hold.

import fs from 'node:fs';
import { azLower, nfc, asciiApostrophes } from '../core/unicode.js';

/**
 * Canonical comparison key for a word:
 * NFC → ASCII apostrophes → ASCII hyphen → Azerbaijani lowercase → trim.
 * The build script writes the list in exactly this form.
 *
 * Dash variants (en/em, figure, non-breaking hyphen) are folded to "-" here so
 * that a personal-dictionary entry typed with a dash still matches. Note that
 * tokenisation deliberately does *not* treat a dash as a word joiner — a dash
 * where a hyphen belongs is a punctuation issue, not a spelling one.
 */
export function wordKey(word) {
  return azLower(
    asciiApostrophes(nfc(String(word ?? '')))
      .replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, '-')
      .trim(),
  );
}

function encode(word) {
  return Buffer.from(word, 'utf8');
}

/** Build {buf, offsets} from an array of already-canonical words. */
function indexFromWords(words) {
  const sorted = [...words].sort();
  if (!sorted.length) return { buf: Buffer.alloc(0), offsets: new Uint32Array(0), count: 0 };
  const buf = Buffer.from(`${sorted.join('\n')}\n`, 'utf8');
  return { ...indexBuffer(buf), count: sorted.length };
}

/** Build {buf, offsets} from an existing newline-delimited Buffer. */
function indexBuffer(buf) {
  const offsets = [];
  let start = 0;
  for (let i = 0; i <= buf.length; i += 1) {
    if (i === buf.length || buf[i] === 10) {
      if (i > start && buf[start] !== 35 /* '#' */) offsets.push(start);
      start = i + 1;
    }
  }
  return { buf, offsets: Uint32Array.from(offsets) };
}

function lineAt(buf, offsets, i) {
  const start = offsets[i];
  let end = start;
  while (end < buf.length && buf[end] !== 10) end += 1;
  return { start, end };
}

/** Verify that lines are in ascending UTF-8 byte order (binary search needs it). */
function isSorted(buf, offsets) {
  for (let i = 1; i < offsets.length; i += 1) {
    const a = lineAt(buf, offsets, i - 1);
    const b = lineAt(buf, offsets, i);
    if (Buffer.compare(buf.subarray(a.start, a.end), buf.subarray(b.start, b.end)) > 0) return false;
  }
  return true;
}

export class WordList {
  /**
   * @param {{words?:Iterable<string>, buf?:Buffer, source?:string,
   *          degraded?:boolean, freq?:Map<string,number>}} init
   */
  constructor(init = {}) {
    this.source = init.source ?? 'none';
    this.degraded = Boolean(init.degraded);
    this.freq = init.freq instanceof Map ? init.freq : new Map();

    let buf = init.buf;
    let offsets;
    if (buf) {
      ({ offsets } = indexBuffer(buf));
      // Safety net: if the file is not byte-sorted, fall back to an in-memory sort
      // so binary search can never silently lie.
      if (!isSorted(buf, offsets)) {
        const words = [];
        for (let i = 0; i < offsets.length; i += 1) {
          const { start, end } = lineAt(buf, offsets, i);
          words.push(buf.toString('utf8', start, end));
        }
        ({ buf, offsets } = { ...indexFromWords(words) });
      }
      this.buf = buf;
      this.offsets = offsets;
    } else if (init.words) {
      const words = [...init.words].map(wordKey).filter(Boolean);
      const built = indexFromWords(words);
      this.buf = built.buf;
      this.offsets = built.offsets;
    } else {
      this.buf = Buffer.alloc(0);
      this.offsets = new Uint32Array(0);
    }
    this._count = this.offsets.length;
  }

  get size() {
    return this._count;
  }

  /** First index whose line is >= target. */
  _lowerBound(target) {
    let lo = 0;
    let hi = this._count;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const { start, end } = lineAt(this.buf, this.offsets, mid);
      if (Buffer.compare(this.buf.subarray(start, end), target) < 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Is this word known? Azerbaijani-case-insensitive. */
  has(word) {
    const key = wordKey(word);
    if (!key || !this._count) return false;
    const target = encode(key);
    const i = this._lowerBound(target);
    if (i >= this._count) return false;
    const { start, end } = lineAt(this.buf, this.offsets, i);
    return Buffer.compare(this.buf.subarray(start, end), target) === 0;
  }

  /** Raw corpus frequency (0 when unknown). */
  freqOf(word) {
    return this.freq.get(wordKey(word)) ?? 0;
  }

  /** All known words starting with `prefix`, ascending. */
  withPrefix(prefix, limit = 2000) {
    const p = wordKey(prefix);
    if (!p || !this._count) return [];
    const target = encode(p);
    const out = [];
    for (let i = this._lowerBound(target); i < this._count && out.length < limit; i += 1) {
      const { start, end } = lineAt(this.buf, this.offsets, i);
      const line = this.buf.subarray(start, end);
      if (line.length < target.length || Buffer.compare(line.subarray(0, target.length), target) !== 0) break;
      out.push(this.buf.toString('utf8', start, end));
    }
    return out;
  }

  /** Iterate every known word (debug / export only — 1.7M items). */
  *[Symbol.iterator]() {
    for (let i = 0; i < this._count; i += 1) {
      const { start, end } = lineAt(this.buf, this.offsets, i);
      yield this.buf.toString('utf8', start, end);
    }
  }

  /** Personal-dictionary additions layered on top of the static list. */
  addWord(word) {
    const key = wordKey(word);
    if (!key || this.has(key)) return false;
    (this._extra ??= new Set()).add(key);
    return true;
  }

  /** Known via the static list OR a runtime addition. */
  knows(word) {
    if (this.has(word)) return true;
    const key = wordKey(word);
    return Boolean(this._extra && this._extra.has(key));
  }
}

/** Parse the word list file body (one word per line, `#` comments). */
export function parseWordListText(text) {
  const words = [];
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const key = wordKey(line);
    if (key) words.push(key);
  }
  return words;
}

/** Parse `word\tfrequency` lines. */
export function parseFreqText(text) {
  const freq = new Map();
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [w, f] = line.split('\t');
    const key = wordKey(w);
    const value = Number(f);
    if (key && Number.isFinite(value)) freq.set(key, value);
  }
  return freq;
}

function readFreq(path, log) {
  try {
    return parseFreqText(fs.readFileSync(path, 'utf8'));
  } catch {
    if (log) log('ℹ Tezlik faylı yoxdur — təkliflər tezliyə görə sıralanmayacaq.');
    return new Map();
  }
}

/**
 * Load from disk. Never throws — a fresh clone without a built dictionary still
 * works, just with a small bundled list and an honest `degraded: true`.
 * @param {{wordlistPath:string, freqPath:string, corePath?:string, log?:Function}} opts
 * @returns {WordList}
 */
export function loadWordList(opts) {
  const log = opts.log ?? (() => {});
  const freq = readFreq(opts.freqPath, log);

  try {
    const buf = fs.readFileSync(opts.wordlistPath);
    if (buf.length > 0) {
      const wl = new WordList({ buf, freq, source: 'az-wordlist.txt', degraded: false });
      if (wl.size > 0) return wl;
    }
  } catch {
    /* fall through to the core list */
  }

  if (opts.corePath) {
    try {
      const words = parseWordListText(fs.readFileSync(opts.corePath, 'utf8'));
      if (words.length) {
        log(`⚠ Sözlük faylı tapılmadı (${opts.wordlistPath}). Kiçik ehtiyat siyahı ilə işləyir.`);
        log('  Tam siyahı üçün: npm run build:dict');
        return new WordList({ words, freq, source: 'core-words.txt', degraded: true });
      }
    } catch {
      /* nothing at all */
    }
  }

  log('⚠ Heç bir söz siyahısı yüklənmədi — yazılış yoxlaması söndürüldü.');
  return new WordList({ words: [], freq, source: 'none', degraded: true });
}
