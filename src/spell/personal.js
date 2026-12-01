// src/spell/personal.js
//
// The personal dictionary: dictionary.txt, one entry per line, `#` starts a
// comment (whole-line or trailing).
//
// Rules that matter:
//   * Anything listed here — names, jargon, abbreviations — is never flagged
//     by ANY layer. The spelling layer skips it, and the shared span filter
//     drops issues from every other layer that fall inside it.
//   * Multi-word entries ("Nizami Gəncəvi") protect the whole phrase.
//   * The file is hot-reloaded when it changes on disk.
//   * Yazı only ever APPENDS a single clean line ("Add to dictionary").
//     Generated data must never be written here.

import fs from 'node:fs';
import path from 'node:path';
import { azLower, nfc, iterateWords, asciiApostrophes, isWordChar } from '../core/unicode.js';

/** Strip a trailing `# comment` that is not part of the entry. */
function stripComment(line) {
  const idx = line.indexOf('#');
  if (idx <= 0) return idx === 0 ? '' : line;
  return line.slice(0, idx);
}

/** Normalise one entry for matching. */
export function normalizeEntry(entry) {
  return azLower(asciiApostrophes(nfc(entry))).replace(/\s+/g, ' ').trim();
}

export class PersonalDictionary {
  /**
   * @param {string} file absolute path to dictionary.txt
   * @param {{log?:Function}} [opts]
   */
  constructor(file, opts = {}) {
    this.file = file;
    this.log = opts.log ?? (() => {});
    this.single = new Set(); // one-word entries
    this.phrases = []; // [{ words: string[], raw: string }]
    this.mtimeMs = -1;
    this.size = 0;
    this.reloadIfChanged(true);
  }

  /** Re-read the file if its mtime changed. Cheap: one stat per check. */
  reloadIfChanged(force = false) {
    let stat;
    try {
      stat = fs.statSync(this.file);
    } catch {
      if (force || this.mtimeMs !== 0) this.reset([]);
      this.mtimeMs = 0;
      return false;
    }
    if (!force && stat.mtimeMs === this.mtimeMs) return false;

    let text = '';
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch {
      this.reset([]);
      this.mtimeMs = stat.mtimeMs;
      return true;
    }
    this.mtimeMs = stat.mtimeMs;
    this.reset(this.parse(text));
    return true;
  }

  parse(text) {
    const entries = [];
    for (const rawLine of String(text ?? '').split('\n')) {
      const body = stripComment(rawLine).trim();
      if (!body) continue;
      const norm = normalizeEntry(body);
      if (norm) entries.push({ norm, raw: body });
    }
    return entries;
  }

  reset(entries) {
    this.single = new Set();
    this.phrases = [];
    for (const { norm, raw } of entries) {
      if (norm.includes(' ')) {
        this.phrases.push({ words: norm.split(' '), raw });
      } else {
        this.single.add(norm);
      }
    }
    this.size = this.single.size + this.phrases.length;
    this._phraseSpans = null;
  }

  /** Does the personal dictionary contain this exact word (any case)? */
  has(word) {
    const key = normalizeEntry(word);
    if (!key) return false;
    if (!key.includes(' ') && this.single.has(key)) return true;
    return this.hasPhrase(key);
  }

  hasPhrase(phraseKey) {
    const words = phraseKey.split(' ');
    if (words.length < 2) return false;
    return this.phrases.some((p) => p.words.length === words.length && p.words.every((w, i) => w === words[i]));
  }

  /** Every single-word entry, for prompt hints / debugging. */
  words() {
    return [...this.single];
  }

  /** Multi-word entries, longest first (so "Nizami Gəncəvi" beats "Nizami"). */
  phraseEntries() {
    return [...this.phrases].sort((a, b) => b.words.length - a.words.length);
  }

  /**
   * Spans of `text` covered by personal phrases. Computed per check and cached
   * while the dictionary is unchanged; the caller passes the text it is using.
   * @param {string} text
   * @returns {Array<{start:number,end:number}>}
   */
  phraseSpans(text) {
    if (this._phraseSpans && this._phraseSpans.text === text) return this._phraseSpans.spans;
    const spans = [];
    if (this.phrases.length && text) {
      const tokens = iterateWords(text);
      const keys = tokens.map((t) => normalizeEntry(t.word));
      for (const entry of this.phraseEntries()) {
        const len = entry.words.length;
        for (let i = 0; i + len <= keys.length; i += 1) {
          let ok = true;
          for (let k = 0; k < len; k += 1) {
            if (keys[i + k] !== entry.words[k]) {
              ok = false;
              break;
            }
          }
          if (ok) spans.push({ start: tokens[i].start, end: tokens[i + len - 1].end });
        }
      }
    }
    this._phraseSpans = { text, spans };
    return spans;
  }

  /** Is the span [start,end) inside a personal phrase? */
  coversSpan(text, start, end) {
    return this.phraseSpans(text).some((s) => start >= s.start && end <= s.end);
  }

  /**
   * Append one entry to dictionary.txt.
   * Only a single clean line is ever written; existing content is untouched.
   * @returns {{ok:boolean, added:boolean, reason?:string}}
   */
  add(entry) {
    const raw = String(entry ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (!raw) return { ok: false, added: false, reason: 'boş' };
    if (raw.length > 64) return { ok: false, added: false, reason: 'çox uzun' };
    // Refuse anything that is not a word-like phrase (no punctuation soup).
    if (!/^[\p{L}\p{M}][\p{L}\p{M}'’\-\s]*$/u.test(raw)) {
      return { ok: false, added: false, reason: 'yanlış simvol' };
    }
    if (this.has(raw)) return { ok: true, added: false, reason: 'artıq var' };

    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      if (!fs.existsSync(this.file)) {
        fs.writeFileSync(this.file, '# Şəxsi lüğət — hər sətirdə bir söz/ad. # ilə şərh yazmaq olar.\n', 'utf8');
      }
      const existing = fs.readFileSync(this.file, 'utf8');
      const needsNewline = existing.length > 0 && !existing.endsWith('\n');
      fs.appendFileSync(this.file, `${needsNewline ? '\n' : ''}${raw}\n`, 'utf8');
      this.reloadIfChanged(true);
      return { ok: true, added: true };
    } catch (err) {
      return { ok: false, added: false, reason: err.message };
    }
  }
}

/**
 * Build per-check protected spans: personal phrases, URLs, e-mails and other
 * things no layer should ever flag.
 * @returns {Array<{start:number,end:number}>}
 */
export function protectedSpans(text, personal) {
  const spans = [...(personal ? personal.phraseSpans(text) : [])];
  for (const m of text.matchAll(/[a-z][a-z0-9+.-]*:\/\/[^\s<>()"']+/giu)) {
    spans.push({ start: m.index, end: m.index + m[0].length });
  }
  for (const m of text.matchAll(/[^\s@<>()"']+@[^\s@<>()"']+\.[a-z]{2,}/giu)) {
    spans.push({ start: m.index, end: m.index + m[0].length });
  }
  return spans;
}

export function spanInsideAny(span, list) {
  return list.some((s) => span.start >= s.start && span.end <= s.end);
}

/** True when a character can start a personal entry (letters only). */
export function isEntryStart(ch) {
  return Boolean(ch) && isWordChar(ch);
}
