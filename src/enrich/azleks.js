// src/enrich/azleks.js
//
// AZLEKS (azleks.az) dictionary lookup — a provider for src/enrich/enrich.js.
//
// Speed design (the whole point): the local check NEVER waits for this.
//   * cache-first: a persistent JSON cache answers repeat words instantly,
//     across restarts, with zero network;
//   * only unknown words the local layer could not fix are ever sent,
//     at most `maxPerCheck` per check (default 5);
//   * identical concurrent lookups share one request (dedupe);
//   * requests run through a bounded queue (default concurrency 1) with a
//     minimum gap between network starts (default 2 s, per robots.txt
//     crawl-delay noted in README) — politeness costs background time,
//     never user-visible time;
//   * short timeout (default 5 s) and every failure resolves to "no
//     opinion" instead of throwing. Offline = local results, unchanged.
//
// Verified live 2026-12-14 (3 requests total, spaced): the search form is
//   GET https://azleks.az/dictionary?search=<word>
// and results list headwords as <h3 class="bash-soz">. A misspelling
// ("kitabxna") returns near headwords ("kitabxana", ...), which is what
// makes this useful for correction suggestions. Nothing else about the
// site's behaviour is assumed; parsing is defensive and failure is silent.

import { azLower, nfc } from '../core/unicode.js';
import { readJson, writeJsonAtomic } from '../util/json-store.js';
import { distance } from '../spell/edit-distance.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const FOUND_TTL_MS = 30 * DAY_MS;
const NOT_FOUND_TTL_MS = 7 * DAY_MS;

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
};

export function decodeEntities(s) {
  return String(s ?? '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, body) => {
    if (body[0] === '#') {
      const cp = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return ENTITIES[body.toLowerCase()] ?? m;
  });
}

/**
 * Extract headwords from an AZLEKS search-results page.
 * Headword markup: <h3 class="bash-soz"><strong>kitab
 *   <span class="teleffuz">[kitap]</span> ...</strong></h3>
 * Stress marks split letters with <span class="vurgu">, so tags are removed
 * WITHOUT inserting spaces, then whitespace is collapsed.
 */
export function parseAzleksHeadwords(html) {
  const out = [];
  const seen = new Set();
  for (const m of String(html ?? '').matchAll(/<h3[^>]*class="[^"]*bash-soz[^"]*"[^>]*>(.*?)<\/h3>/gis)) {
    let inner = m[1];
    inner = inner.replace(/<sup\b[^>]*>.*?<\/sup>/gis, '');
    inner = inner.replace(/<span[^>]*class="[^"]*(teleffuz|nitq-hissesi|etimologiya)[^"]*"[^>]*>.*?<\/span>/gis, '');
    inner = inner.replace(/<em\b[^>]*>.*?<\/em>/gis, '');
    const text = decodeEntities(inner.replace(/<[^>]+>/g, ''))
      .replace(/[\u00a0\s]+/g, ' ')
      .trim()
      .replace(/\s*\d+$/, '');
    if (!text) continue;
    const key = azLower(text);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

/** Rank headwords as correction suggestions for `word`. */
export function rankSuggestions(word, headwords, limit = 4) {
  const lower = azLower(nfc(word));
  return headwords
    .filter((h) => !h.includes(' ')) // single words only for word correction
    .map((h) => ({ h, d: distance(lower, azLower(h)) }))
    .filter(({ h, d }) => azLower(h) !== lower && (d <= 2 || azLower(h).startsWith(lower)))
    .sort((a, b) => a.d - b.d || a.h.length - b.h.length || (a.h < b.h ? -1 : 1))
    .slice(0, limit)
    .map(({ h }) => h);
}

export class AzleksAdapter {
  /**
   * @param {object} [opts]
   * @param {boolean} [opts.enabled]
   * @param {string} [opts.baseUrl]
   * @param {string} [opts.cacheFile] persistent cache path (omit = memory only)
   * @param {Function} [opts.fetchImpl] injectable for tests
   * @param {number} [opts.timeoutMs]
   * @param {number} [opts.minDelayMs] min gap between network request starts
   * @param {number} [opts.concurrency] bounded queue width (default 1)
   * @param {string} [opts.userAgent]
   * @param {Function} [opts.now] clock, injectable for tests
   * @param {Function} [opts.sleep] injectable for tests
   */
  constructor(opts = {}) {
    this.name = 'azleks';
    this.explanation_az = 'AZLEKS lüğətinə görə yaxın variantlar təklif olunur.';
    this.enabled = opts.enabled !== false;
    this.baseUrl = String(opts.baseUrl ?? 'https://azleks.az').replace(/\/$/, '');
    this.cacheFile = opts.cacheFile ?? null;
    this.fetchImpl = opts.fetchImpl ?? ((...args) => fetch(...args));
    this.timeoutMs = opts.timeoutMs ?? 5000;
    this.minDelayMs = opts.minDelayMs ?? 2000;
    this.concurrency = Math.max(1, opts.concurrency ?? 1);
    this.userAgent = opts.userAgent ?? 'Yazi/1.0 (personal Azerbaijani checker; low-rate, cached)';
    this.now = opts.now ?? (() => Date.now());
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

    this.cache = null; // lazy: { key: {found, headwords, at} }
    this.inflight = new Map(); // key -> Promise (dedupe)
    this.queue = []; // pending jobs
    this.active = 0;
    this.lastStartAt = 0;
  }

  loadCache() {
    if (this.cache) return this.cache;
    const raw = this.cacheFile ? readJson(this.cacheFile, {}) : {};
    this.cache = raw && typeof raw === 'object' && raw.entries ? raw.entries : {};
    return this.cache;
  }

  saveCache() {
    if (!this.cacheFile) return;
    writeJsonAtomic(this.cacheFile, { version: 1, entries: this.cache });
  }

  cacheHit(key) {
    const entry = this.loadCache()[key];
    if (!entry) return null;
    const ttl = entry.found ? FOUND_TTL_MS : NOT_FOUND_TTL_MS;
    if (this.now() - entry.at > ttl) return null;
    return entry;
  }

  /**
   * Provider interface: lookupWord(word).
   * Resolves to {word, found, headwords, suggestions, cached} or null.
   * Never throws, never blocks the caller beyond its own await.
   */
  async lookupWord(word) {
    if (!this.enabled) return null;
    const clean = nfc(String(word ?? '')).trim();
    if (clean.length < 2) return null;
    const key = azLower(clean);

    const hit = this.cacheHit(key);
    if (hit) return this.result(clean, hit, true);

    if (this.inflight.has(key)) return this.inflight.get(key);
    const promise = this.enqueue(() => this.fetchWord(clean, key))
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, promise);
    return promise;
  }

  result(word, entry, cached) {
    return {
      word,
      found: Boolean(entry.found),
      headwords: entry.headwords ?? [],
      suggestions: rankSuggestions(word, entry.headwords ?? []),
      cached,
    };
  }

  enqueue(job) {
    return new Promise((resolve) => {
      this.queue.push({ job, resolve });
      this.pump();
    });
  }

  pump() {
    while (this.active < this.concurrency && this.queue.length) {
      const { job, resolve } = this.queue.shift();
      this.active += 1;
      (async () => {
        try {
          const wait = this.lastStartAt + this.minDelayMs - this.now();
          if (this.lastStartAt && wait > 0) await this.sleep(wait);
          this.lastStartAt = this.now();
          resolve(await job());
        } catch {
          resolve(null);
        } finally {
          this.active -= 1;
          this.pump();
        }
      })();
    }
  }

  async fetchWord(word, key) {
    const url = `${this.baseUrl}/dictionary?search=${encodeURIComponent(word)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        headers: { 'user-agent': this.userAgent, accept: 'text/html' },
        signal: controller.signal,
      });
      if (!res || !res.ok) return null; // offline / blocked / 5xx: no opinion
      const html = await res.text();
      const headwords = parseAzleksHeadwords(html);
      const entry = {
        found: headwords.some((h) => azLower(h) === key),
        headwords: headwords.slice(0, 20),
        at: this.now(),
      };
      this.loadCache()[key] = entry;
      this.saveCache();
      return this.result(word, entry, false);
    } catch {
      return null; // timeout, DNS, abort — local results stand
    } finally {
      clearTimeout(timer);
    }
  }
}
