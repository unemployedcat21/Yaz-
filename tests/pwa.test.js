// tests/pwa.test.js — PWA shell, generated icons, offline rules fallback,
// Capacitor/Android CI wiring. No network beyond loopback, no binaries
// committed: icons and the client lib are generated into temp dirs here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';
import { createChecker } from '../src/check.js';
import { getConfig } from '../src/core/config.js';
import { WordList } from '../src/spell/wordlist.js';
import { checkRulesOnly } from '../src/client-check.js';
import { buildWeb, encodePng, iconPixel, CLIENT_MODULES } from '../scripts/build-web.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('manifest is valid and installable-shaped', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'));
  assert.equal(manifest.short_name, 'Yazı');
  assert.equal(manifest.lang, 'az');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.theme_color, '#6e3cc0');
  assert.ok(manifest.start_url && manifest.scope);
  const sizes = manifest.icons.map((i) => `${i.sizes}:${i.purpose}`);
  assert.ok(sizes.includes('192x192:any'));
  assert.ok(sizes.includes('512x512:any'));
  assert.ok(sizes.includes('512x512:maskable'));
  assert.ok(manifest.icons.some((i) => i.type === 'image/svg+xml'));
});

test('index.html links manifest, theme colour and install UI', () => {
  const html = read('public/index.html');
  assert.match(html, /rel="manifest" href="manifest\.webmanifest"/);
  assert.match(html, /name="theme-color" content="#6e3cc0"/);
  assert.match(html, /id="install-box"/);
  assert.match(html, /Quraşdır/);
  assert.match(html, /Windows \(Edge/);
  assert.match(html, /Android \(Chrome\)/);
});

test('service worker caches the shell and never the API', () => {
  const sw = read('public/sw.js');
  assert.match(sw, /yazi-shell-v3/);
  for (const asset of ['./index.html', './app.js', './editor-core.js',
    './lib/client-check.js', './lib/layers/rules.js',
    './lib/layers/style.js', './lib/layers/spelling.js',
    './lib/spell/compact-dict.js', './dict/az-compact.txt',
    './manifest.webmanifest']) {
    assert.ok(sw.includes(`'${asset}'`), `shell precaches ${asset}`);
  }
  assert.match(sw, /request\.method !== 'GET'/);
  assert.match(sw, /pathname\.startsWith\('\/api\/'\)/);
});

test('app.js registers the SW, handles install prompt, falls back offline', () => {
  const js = read('public/app.js');
  assert.match(js, /serviceWorker\.register\('\.\/sw\.js'\)/);
  assert.match(js, /beforeinstallprompt/);
  assert.match(js, /display-mode: standalone/);
  assert.match(js, /import\('\.\/lib\/client-check\.js'\)/);
  assert.match(js, /yalnız AZLEKS yoxlanılmadı/);
  assert.match(js, /dict\/az-compact\.txt/);
});

test('icon encoder produces real PNGs of the right size', () => {
  const png = encodePng(64, iconPixel());
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.readUInt32BE(16), 64); // IHDR width
  assert.equal(png.readUInt32BE(20), 64); // IHDR height
  // Centre pixel is crystal, corner is transparent (rounded), maskable
  // corner is full-bleed purple.
  const px = iconPixel();
  assert.equal(px(0, 0, 512)[3], 0);
  assert.equal(px(256, 256, 512)[3], 255);
  assert.deepEqual(iconPixel({ maskable: true })(0, 0, 512), [0x6e, 0x3c, 0xc0, 255]);
});

test('build:web generates icons, client lib and dist-web', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yazi-web-'));
  try {
    const publicDir = path.join(tmp, 'public');
    fs.mkdirSync(publicDir, { recursive: true });
    for (const f of ['index.html', 'app.js', 'editor-core.js', 'style.css', 'sw.js',
      'manifest.webmanifest', 'icon.svg']) {
      fs.copyFileSync(path.join(ROOT, 'public', f), path.join(publicDir, f));
    }
    const distDir = path.join(tmp, 'dist-web');
    const { icons, modules } = buildWeb({ root: ROOT, publicDir, distDir });
    assert.equal(modules, CLIENT_MODULES.length);
    assert.ok(icons >= 8);
    for (const rel of ['index.html', 'manifest.webmanifest', 'sw.js',
      'icons/icon-192.png', 'icons/icon-512.png',
      'icons/icon-maskable-512.png', 'lib/client-check.js',
      'lib/layers/rules.js', 'lib/layers/style.js', 'lib/layers/spelling.js',
      'lib/spell/compact-dict.js', 'dict/az-compact.txt', 'lib/core/protected.js',
      'editor-core.js']) {
      assert.ok(fs.existsSync(path.join(distDir, rel)), `dist-web has ${rel}`);
    }
    const png = fs.readFileSync(path.join(distDir, 'icons/icon-512.png'));
    assert.equal(png.readUInt32BE(16), 512);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('client rules-only check: punctuation yes, spelling honestly absent', () => {
  const result = checkRulesOnly('salam , dünya.bu gün hava çox gözəldir');
  assert.equal(result.mode, 'rules-only');
  assert.equal(result.enrichable, 0);
  assert.ok(result.issues.some((i) => i.rule === 'space-before-punctuation'));
  assert.ok(result.issues.some((i) => i.rule === 'sentence-capitalization'));
  assert.ok(result.issues.every((i) => i.source === 'rules' || i.source === 'style'));
  // A misspelling alone produces no fake spelling issue offline.
  const spellingOnly = checkRulesOnly('Kitabxna çox böyükdür və gözəldir.');
  assert.ok(spellingOnly.issues.every((i) => i.type !== 'spelling'));
  // URLs stay protected on-device too.
  const withUrl = checkRulesOnly('Bax https://example.az/sehife , sonra yaz.');
  assert.ok(withUrl.issues.every((i) => !i.original.includes('example')));
});

test('capacitor config and Android CI workflow are wired for a debug APK', () => {
  const config = JSON.parse(read('capacitor.config.json'));
  assert.equal(config.webDir, 'dist-web');
  assert.equal(config.appName, 'Yazı');
  assert.ok(config.appId.includes('.'));
  const workflow = read('.github/workflows/android.yml');
  assert.match(workflow, /workflow_dispatch/);
  assert.match(workflow, /setup-java@v4/);
  assert.match(workflow, /npm run build:web/);
  assert.match(workflow, /cap add android/);
  assert.match(workflow, /cap sync android/);
  assert.match(workflow, /assembleDebug/);
  assert.match(workflow, /upload-artifact@v4/);
  assert.match(workflow, /app-debug\.apk/);
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.devDependencies['@capacitor/cli']);
  assert.ok(pkg.devDependencies['@capacitor/android']);
  assert.equal(pkg.scripts['build:web'], 'node scripts/build-web.mjs');
});

async function withServer(fn) {
  const config = getConfig();
  const wordlist = new WordList({
    words: ['salam', 'dünya'], freq: new Map(), source: 'core-words.txt', degraded: true,
  });
  const checker = createChecker({ wordlist, config, provider: null });
  const server = createApp({ config, checker }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}

test('server serves sw.js and manifest with PWA headers', async () => {
  await withServer(async (base) => {
    const sw = await fetch(`${base}/sw.js`);
    assert.equal(sw.status, 200);
    assert.equal(sw.headers.get('service-worker-allowed'), '/');
    assert.match(sw.headers.get('cache-control'), /no-cache/);
    assert.match(sw.headers.get('content-type'), /javascript/);

    const manifest = await fetch(`${base}/manifest.webmanifest`);
    assert.equal(manifest.status, 200);
    assert.match(manifest.headers.get('content-type'), /application\/manifest\+json/);
    assert.equal((await manifest.json()).short_name, 'Yazı');

    const icon = await fetch(`${base}/icon.svg`);
    assert.equal(icon.status, 200);
    assert.match(icon.headers.get('content-type'), /image\/svg\+xml/);
  });
});
