// tests/azleks.test.js — AZLEKS adapter + enrichment seam.
// All network is mocked. The one live verification (URL format) was done
// manually on 2026-12-14 and is documented in src/enrich/azleks.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AzleksAdapter, parseAzleksHeadwords, rankSuggestions,
} from '../src/enrich/azleks.js';
import { enrichIssues, enrichmentCandidates } from '../src/enrich/enrich.js';
import { createChecker } from '../src/check.js';
import { WordList } from '../src/spell/wordlist.js';
import { createIssue } from '../src/core/issue.js';

// Fixture mirrors the real markup verified live: h3.bash-soz headwords,
// pronunciation in span.teleffuz, stress split via span.vurgu.
const FIXTURE_HTML = `
<h3 class="bash-soz"><strong>kitabxana <span class="teleffuz">[kitapxana]</span>
<span class="nitq-hissesi"><em>isim</em></span> </strong>
<span class="etimologiya">ərəb/fars</span></h3>
<h3 class="bash-soz"><strong>kitabxanaçı <span class="teleffuz">[kitapxanaçı]</span></strong></h3>
<h3 class="bash-soz"><strong>ab<span class="vurgu">a</span><sup>1</sup>
<span class="teleffuz">[aba]</span></strong></h3>
<h3 class="bash-soz"><strong>kitabxana müdiri</strong></h3>`;

function htmlResponse(html, ok = true) {
  return { ok, status: ok ? 200 : 503, text: async () => html };
}

function tmpCache() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yazi-azleks-'));
  return path.join(dir, 'azleks-cache.json');
}

test('parser extracts headwords, joins stress splits, drops pronunciation', () => {
  assert.deepEqual(parseAzleksHeadwords(FIXTURE_HTML), [
    'kitabxana', 'kitabxanaçı', 'aba', 'kitabxana müdiri',
  ]);
  assert.deepEqual(parseAzleksHeadwords('<html>no results</html>'), []);
  assert.deepEqual(parseAzleksHeadwords(''), []);
});

test('suggestions rank by edit distance and skip phrases', () => {
  const ranked = rankSuggestions('kitabxna', parseAzleksHeadwords(FIXTURE_HTML));
  assert.equal(ranked[0], 'kitabxana');
  assert.ok(!ranked.some((s) => s.includes(' ')));
});

test('lookup builds the verified search URL and reports found/suggestions', async () => {
  const urls = [];
  const adapter = new AzleksAdapter({
    minDelayMs: 0,
    fetchImpl: async (url) => { urls.push(url); return htmlResponse(FIXTURE_HTML); },
  });
  const miss = await adapter.lookupWord('kitabxna');
  assert.equal(urls[0], 'https://azleks.az/dictionary?search=kitabxna');
  assert.equal(miss.found, false);
  assert.equal(miss.suggestions[0], 'kitabxana');
  const hit = await adapter.lookupWord('kitabxana');
  assert.equal(hit.found, true);
});

test('persistent cache: second adapter instance answers without network', async () => {
  const cacheFile = tmpCache();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return htmlResponse(FIXTURE_HTML); };
  const first = new AzleksAdapter({ minDelayMs: 0, cacheFile, fetchImpl });
  await first.lookupWord('kitabxna');
  assert.equal(calls, 1);
  assert.ok(fs.existsSync(cacheFile));

  const second = new AzleksAdapter({
    minDelayMs: 0,
    cacheFile,
    fetchImpl: async () => { throw new Error('network must not be touched'); },
  });
  const cached = await second.lookupWord('kitabxna');
  assert.equal(cached.cached, true);
  assert.equal(cached.suggestions[0], 'kitabxana');
});

test('concurrent identical lookups dedupe to one request', async () => {
  let calls = 0;
  const adapter = new AzleksAdapter({
    minDelayMs: 0,
    fetchImpl: async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return htmlResponse(FIXTURE_HTML);
    },
  });
  const [a, b, c] = await Promise.all([
    adapter.lookupWord('kitabxna'),
    adapter.lookupWord('Kitabxna'),
    adapter.lookupWord('kitabxna'),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(a.suggestions, b.suggestions);
  assert.deepEqual(b.suggestions, c.suggestions);
});

test('timeout and offline failure resolve to no opinion, never throw', async () => {
  const slow = new AzleksAdapter({
    minDelayMs: 0,
    timeoutMs: 20,
    fetchImpl: (url, opts) => new Promise((resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }),
  });
  assert.equal(await slow.lookupWord('kitabxna'), null);

  const offline = new AzleksAdapter({
    minDelayMs: 0,
    fetchImpl: async () => { throw new Error('ENOTFOUND'); },
  });
  assert.equal(await offline.lookupWord('kitabxna'), null);

  const blocked = new AzleksAdapter({
    minDelayMs: 0,
    fetchImpl: async () => htmlResponse('nope', false),
  });
  assert.equal(await blocked.lookupWord('kitabxna'), null);
});

test('queue is bounded and honours the minimum delay between requests', async () => {
  let active = 0;
  let maxActive = 0;
  const starts = [];
  const adapter = new AzleksAdapter({
    minDelayMs: 40,
    concurrency: 1,
    fetchImpl: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      starts.push(Date.now());
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      return htmlResponse(FIXTURE_HTML);
    },
  });
  await Promise.all([
    adapter.lookupWord('birinci'), adapter.lookupWord('ikinci'), adapter.lookupWord('üçüncü'),
  ]);
  assert.equal(maxActive, 1);
  assert.equal(starts.length, 3);
  assert.ok(starts[1] - starts[0] >= 35, `gap was ${starts[1] - starts[0]}ms`);
  assert.ok(starts[2] - starts[1] >= 35, `gap was ${starts[2] - starts[1]}ms`);
});

function spellingIssue(word, start = 0, extra = {}) {
  return createIssue({
    start, end: start + word.length, original: word,
    suggestions: [], replacement: null,
    type: 'spelling', severity: 'error',
    explanation_az: 'Bu söz lüğətdə yoxdur.',
    source: 'spell:hunspell', confidence: 0.4, ...extra,
  });
}

test('enrichment only asks about unknown, unconfident words, capped', () => {
  const issues = [
    spellingIssue('kitabxna'),
    spellingIssue('gozel', 10, { suggestions: ['gözəl'], replacement: 'gözəl', confidence: 0.9 }),
    ...Array.from({ length: 8 }, (_, i) => spellingIssue(`soz${i}`, 20 + i * 6)),
  ];
  const candidates = enrichmentCandidates(issues, { max: 5 });
  assert.equal(candidates.length, 5);
  assert.equal(candidates[0].original, 'kitabxna');
  assert.ok(!candidates.some((i) => i.original === 'gozel'));
});

test('enrichment applies provider suggestions and drops false positives', async () => {
  const provider = {
    name: 'azleks',
    enabled: true,
    lookupWord: async (word) => (word === 'kitabxna'
      ? { word, found: false, suggestions: ['kitabxana'] }
      : { word, found: true, suggestions: [] }),
  };
  const issues = [spellingIssue('kitabxna'), spellingIssue('nadirsoz', 10)];
  const result = await enrichIssues('kitabxna nadirsoz', issues, provider);
  assert.equal(result.checked, 2);
  assert.equal(result.enriched, 2);
  assert.equal(result.issues.length, 1); // found word un-flagged
  assert.equal(result.issues[0].replacement, 'kitabxana');
  assert.equal(result.issues[0].source, 'azleks');
});

test('provider failure leaves local issues untouched', async () => {
  const provider = {
    name: 'azleks', enabled: true,
    lookupWord: async () => { throw new Error('down'); },
  };
  const issues = [spellingIssue('kitabxna')];
  const result = await enrichIssues('kitabxna', issues, provider);
  assert.deepEqual(result.issues, issues);
  assert.equal(result.enriched, 0);
});

test('SPEED: slow AZLEKS never delays the local check result', async () => {
  const wordlist = new WordList({ words: ['salam', 'dünya'], freq: new Map(), source: 'test' });
  const slowProvider = {
    name: 'azleks',
    enabled: true,
    lookupWord: async (word) => {
      await new Promise((r) => setTimeout(r, 400)); // painfully slow network
      return { word, found: false, suggestions: ['kitabxana'] };
    },
  };
  const checker = createChecker({ wordlist, config: {}, provider: slowProvider });

  const started = performance.now();
  const local = checker.checkLocal('Salam , kitabxna dünya.');
  const localMs = performance.now() - started;
  assert.ok(local.issues.length >= 2, 'local issues present immediately');
  assert.ok(local.enrichable >= 1);
  assert.ok(localMs < 100, `local check took ${localMs.toFixed(1)}ms with slow AZLEKS pending`);

  // Enrichment still completes afterwards and improves the result.
  const enriched = await checker.enrich(local.text, local.issues);
  assert.ok(enriched.issues.some((i) => i.replacement === 'kitabxana'));
});
