// tests/server.test.js — web UI server: instant local check, separate
// enrichment endpoint, degraded-dictionary honesty. No network beyond
// loopback; the enrichment provider is a mock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { createChecker } from '../src/check.js';
import { getConfig } from '../src/core/config.js';
import { WordList } from '../src/spell/wordlist.js';

async function withServer(fn) {
  const config = getConfig();
  const wordlist = new WordList({
    words: ['salam', 'dünya', 'gözəl'],
    freq: new Map([['gözəl', 200000]]),
    source: 'core-words.txt',
    degraded: true,
  });
  const provider = {
    name: 'azleks',
    enabled: true,
    explanation_az: 'AZLEKS lüğətinə görə yaxın variantlar təklif olunur.',
    lookupWord: async (word) => ({ word, found: false, suggestions: ['kitabxana'] }),
  };
  const checker = createChecker({ wordlist, config, provider });
  const server = createApp({ config, checker }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    server.close();
  }
}

test('serves the Grammarly-style editor page and assets', async () => {
  await withServer(async (base) => {
    const page = await (await fetch(`${base}/`)).text();
    assert.match(page, /id="bubble"/);
    assert.match(page, /id="popover"/);
    assert.match(page, /Yenidən yoxla/);
    assert.match(page, /AZLEKS/);
    const js = await (await fetch(`${base}/app.js`)).text();
    assert.match(js, /localStorage/);
  });
});

test('status reports degraded dictionary honestly', async () => {
  await withServer(async (base) => {
    const data = await (await fetch(`${base}/api/status`)).json();
    assert.equal(data.ok, true);
    assert.equal(data.dictionary.degraded, true);
  });
});

test('/api/check returns merged spelling + rules instantly, no network', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/check`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Salam , gozel kitabxna.' }),
    });
    const data = await res.json();
    assert.ok(data.issues.some((i) => i.rule === 'space-before-punctuation'));
    assert.ok(data.issues.some((i) => i.replacement === 'gözəl'));
    assert.ok(data.enrichable >= 1);
    assert.equal(data.dictionary.degraded, true);
  });
});

test('/api/enrich is a separate call that improves unknown words', async () => {
  await withServer(async (base) => {
    const check = await (await fetch(`${base}/api/check`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Salam kitabxna.' }),
    })).json();
    const enriched = await (await fetch(`${base}/api/enrich`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: check.text, issues: check.issues }),
    })).json();
    assert.ok(enriched.enriched >= 1);
    assert.ok(enriched.issues.some((i) => i.replacement === 'kitabxana'));
  });
});
