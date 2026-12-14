// src/server.js
//
// Step 4: the simple web UI server. Deliberately boring and light —
// express + vanilla HTML/CSS/JS, no external assets — so it
// runs happily on a low-end laptop (target: Acer Aspire 3, 8 GB RAM).
//
//   GET  /            the page (public/)
//   GET  /api/status  dictionary + feature status for the UI banner/badge
//   POST /api/check   {text} -> instant local result (spelling + rules)
//   POST /api/enrich  {text, issues} -> background AZLEKS second opinion
//
// /api/check never touches the network. /api/enrich is a separate call the
// UI makes after rendering, so a slow AZLEKS can never delay a result.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import express from 'express';

import { getConfig, networkStatus, PATHS } from './core/config.js';
import { loadWordList } from './spell/wordlist.js';
import { PersonalDictionary } from './spell/personal.js';
import { createChecker } from './check.js';
import { AzleksAdapter } from './enrich/azleks.js';

/** TRY characters from az.aff when present; spelling falls back gracefully. */
function readTryChars() {
  try {
    const aff = fs.readFileSync(PATHS.hunspellAff, 'utf8');
    const line = aff.split('\n').find((l) => l.startsWith('TRY '));
    return line ? line.slice(4).trim() : undefined;
  } catch {
    return undefined;
  }
}

export function buildChecker(config = getConfig()) {
  const wordlist = loadWordList({
    wordlistPath: PATHS.wordlist,
    freqPath: PATHS.wordFreq,
    corePath: PATHS.coreWords,
    log: (msg) => console.log(msg),
  });
  const personal = new PersonalDictionary(PATHS.personalDictionary);
  const provider = new AzleksAdapter({
    enabled: config.azleks.enabled,
    baseUrl: config.azleks.baseUrl,
    cacheFile: PATHS.azleksCache,
    timeoutMs: config.azleks.timeoutMs,
    minDelayMs: config.azleks.minDelayMs,
    concurrency: config.azleks.concurrency,
    userAgent: config.azleks.userAgent,
  });
  return createChecker({
    wordlist, personal, tryChars: readTryChars(), config, provider,
  });
}

export function createApp({ config = getConfig(), checker = buildChecker(config) } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  app.get('/api/status', (req, res) => {
    const local = checker.checkLocal('');
    res.json({
      ok: true,
      network: networkStatus(config),
      azleksEnabled: Boolean(config.azleks.enabled),
      dictionary: local.dictionary,
    });
  });

  app.post('/api/check', (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text : '';
    res.json(checker.checkLocal(text));
  });

  app.post('/api/enrich', async (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text : '';
    const issues = Array.isArray(req.body?.issues) ? req.body.issues : [];
    // Enrichment failure is not an API failure: local results stand.
    const result = await checker.enrich(text, issues).catch(() => ({
      issues, checked: 0, enriched: 0, provider: null, skipped: true,
    }));
    res.json(result);
  });

  app.use(express.static(PATHS.public, {
    index: 'index.html',
    maxAge: '1h',
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      if (filePath.endsWith('sw.js')) {
        // The service worker must never be served stale, and it controls
        // the whole origin so the installed PWA shell works offline.
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Service-Worker-Allowed', '/');
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      }
      if (filePath.endsWith('.webmanifest')) {
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err?.type === 'entity.too.large' ? 413 : 400;
    res.status(status).json({ ok: false, error: 'Sorğu başa düşülmədi.' });
  });

  return app;
}

const isMain = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const config = getConfig();
  const app = createApp({ config });
  app.listen(config.port, config.host, () => {
    console.log(`Yazı hazırdır: http://${config.host}:${config.port}`);
    console.log(`Rejim: ${networkStatus(config).label}`);
  });
}
