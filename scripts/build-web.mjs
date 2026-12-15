// scripts/build-web.mjs
//
// Zero-dependency web build for the PWA + Android (Capacitor) shell.
// Everything it writes is generated and git-ignored (the push pipeline is
// UTF-8 only, so no PNGs or copied modules are ever committed):
//
//   public/icons/*.png   PWA / launcher icons, drawn pixel by pixel and
//                        encoded with node:zlib — no image libraries.
//   public/lib/**        the pure-JS client checker (on-device spelling +
//                        punctuation + style) copied from src/ with the same
//                        relative layout, so its imports resolve in the browser.
//   public/dict/az-compact.txt
//                        compact on-device dictionary (front-coded, <1 MB)
//                        generated from dict/az-wordfreq.tsv + core-words,
//                        plus the LocalDoc orfoqrafiya headwords when the
//                        cached download is present (CI fetches it; a local
//                        build without it warns and uses committed data).
//   dist-web/**          the complete static site Capacitor packages as
//                        the Android app (webDir in capacitor.config.json).
//
// Run via `npm run build:web` (also wired into prestart/predev and CI).

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { encodeCompactDictionary, compactKey } from '../src/spell/compact-dict.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Client modules copied verbatim; keep in sync with public/sw.js SHELL. */
export const CLIENT_MODULES = [
  'client-check.js',
  'core/unicode.js',
  'core/issue.js',
  'core/merge.js',
  'core/protected.js',
  'layers/rules.js',
  'layers/style.js',
  'layers/spelling.js',
  'spell/restore.js',
  'spell/morphology.js',
  'spell/compact-dict.js',
];

/** Generated compact dictionary asset, relative to public/. */
export const COMPACT_DICT_REL = 'dict/az-compact.txt';
const ORFO_PARQUET = 'dict/az.source-spelling2021.parquet';
const ORFO_HEADWORDS = 'dict/orfo-headwords.txt';
const ORFO_URL = 'https://huggingface.co/datasets/LocalDoc/azerbaijani_spelling_dictionary_2021/resolve/main/data/train-00000-of-00001.parquet';

// ---------------------------------------------------------------- PNG icons
// Minimal PNG encoder: 8-bit RGBA, filter-none rows, zlib deflate.

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/**
 * Encode an RGBA pixel function into a PNG buffer.
 * @param {number} size square edge in px
 * @param {(x:number,y:number,size:number)=>[number,number,number,number]} pixel
 */
export function encodePng(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  let offset = 0;
  for (let y = 0; y < size; y += 1) {
    raw[offset] = 0; // filter: none
    offset += 1;
    for (let x = 0; x < size; x += 1) {
      const [r, g, b, a] = pixel(x, y, size);
      raw[offset] = r; raw[offset + 1] = g; raw[offset + 2] = b; raw[offset + 3] = a;
      offset += 4;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const PURPLE = [0x6e, 0x3c, 0xc0];
const FACETS = [
  // [polygon (unit coords), rgb] — an amethyst crystal, matching icon.svg
  [[[0.5, 0.125], [0.6875, 0.40625], [0.5, 0.40625]], [0xd6, 0xbc, 0xfa]],
  [[[0.5, 0.125], [0.5, 0.40625], [0.3125, 0.40625]], [0x9f, 0x7a, 0xea]],
  [[[0.3125, 0.40625], [0.5, 0.875], [0.5, 0.40625]], [0x80, 0x5a, 0xd5]],
  [[[0.6875, 0.40625], [0.5, 0.875], [0.5, 0.40625]], [0x6b, 0x46, 0xc1]],
];

function inTriangle(px, py, [a, b, c]) {
  const sign = (p, q, r) => (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1]);
  const d1 = sign([px, py], a, b);
  const d2 = sign([px, py], b, c);
  const d3 = sign([px, py], c, a);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

/**
 * The Yazı icon: purple rounded square + amethyst crystal.
 * @param {{maskable?: boolean}} [opts] maskable = full-bleed background with
 *   the crystal inside the safe zone, for Android adaptive icons.
 */
export function iconPixel({ maskable = false } = {}) {
  return (x, y, size) => {
    const u = (x + 0.5) / size;
    const v = (y + 0.5) / size;
    if (!maskable) {
      // Rounded corners, transparent outside.
      const r = 0.1875;
      const dx = Math.max(r - u, u - (1 - r), 0);
      const dy = Math.max(r - v, v - (1 - r), 0);
      if (dx * dx + dy * dy > r * r) return [0, 0, 0, 0];
    }
    // Crystal shrinks into the maskable safe zone (centre 80%).
    const scale = maskable ? 0.78 : 1;
    const cu = 0.5 + (u - 0.5) / scale;
    const cv = 0.5 + (v - 0.5) / scale;
    for (const [poly, rgb] of FACETS) {
      if (inTriangle(cu, cv, poly)) return [...rgb, 255];
    }
    return [...PURPLE, 255];
  };
}

export const ICONS = [
  { file: 'icon-192.png', size: 192 },
  { file: 'icon-512.png', size: 512 },
  { file: 'icon-maskable-512.png', size: 512, maskable: true },
  // Android launcher densities, copied into the generated android/ project
  // by CI (see .github/workflows/android.yml).
  { file: 'ic_launcher-48.png', size: 48 },
  { file: 'ic_launcher-72.png', size: 72 },
  { file: 'ic_launcher-96.png', size: 96 },
  { file: 'ic_launcher-144.png', size: 144 },
  { file: 'ic_launcher-192.png', size: 192 },
];

// ------------------------------------------------------- compact dictionary

const AZ_LETTERS = new Set('abcçdeəfgğhxıijkqlmnoöprsştuüvyz');
const HOMOGLYPHS = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 's', у: 'u', х: 'x', к: 'k', м: 'm',
  т: 't', н: 'n', в: 'v', д: 'd', л: 'l', и: 'i', й: 'y', ј: 'j', һ: 'h',
  ә: 'ə', ғ: 'ğ', ң: 'n', ө: 'ö', ұ: 'u', ү: 'ü', җ: 'j',
};

/** Clean one candidate word for the compact dictionary, or null. */
function canonicalCompact(raw) {
  if (typeof raw !== 'string') return null;
  let w = compactKey([...raw.trim()].map((ch) => HOMOGLYPHS[ch] ?? ch).join(''));
  w = w.replace(/^[-']+|[-']+$/g, '').replace(/-{2,}/g, '-');
  if (w.length < 2 || w.length > 40) return null;
  for (const ch of w) {
    if (ch === '-' || ch === "'") continue;
    if (!AZ_LETTERS.has(ch)) return null;
  }
  return w;
}

function readLinesIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n');
  } catch {
    return null;
  }
}

/**
 * Build the compact dictionary text from committed data (+ cached
 * orfoqrafiya headwords when present). Pure/sync and exported for tests.
 * @returns {{text:string, words:number, sources:string[], orfo:boolean}}
 */
export function buildCompactDictionary({ root = ROOT } = {}) {
  const entries = new Map(); // word -> freq
  const sources = [];
  const add = (raw, freq = 0) => {
    const w = canonicalCompact(raw);
    if (!w) return;
    if (!entries.has(w) || freq > entries.get(w)) entries.set(w, freq);
  };

  const freqLines = readLinesIfExists(path.join(root, 'dict/az-wordfreq.tsv'));
  if (freqLines) {
    sources.push('az-wordfreq.tsv (LocalDoc frequency, MIT)');
    for (const line of freqLines) {
      if (!line || line.startsWith('#')) continue;
      const [w, f] = line.split('\t');
      add(w, Number(f) || 0);
    }
  }
  const coreLines = readLinesIfExists(path.join(root, 'dict/core-words.txt'));
  if (coreLines) {
    sources.push('core-words.txt');
    for (const line of coreLines) {
      const w = line.trim();
      if (w && !w.startsWith('#')) add(w, 0);
    }
  }
  const orfoLines = readLinesIfExists(path.join(root, ORFO_HEADWORDS));
  const orfo = Boolean(orfoLines && orfoLines.some((l) => l.trim()));
  if (orfo) {
    sources.push('orfoqrafiya 2021 headwords (LocalDoc, MIT packaging)');
    for (const line of orfoLines) {
      const w = line.trim();
      if (w && !w.startsWith('#')) add(w, 0);
    }
  }

  const text = encodeCompactDictionary(entries, { source: sources.join(' + ') || 'none' });
  return { text, words: entries.size, sources, orfo };
}

/**
 * Make sure the orfoqrafiya headwords cache exists. Downloads the LocalDoc
 * parquet (documented dataset, MIT packaging — no scraping) and extracts
 * headwords to a gitignored text cache. Only attempted in CI or when
 * YAZI_FETCH_ORFO=1, so a local `npm start` never blocks on the network;
 * any failure warns and the build falls back to committed data.
 */
export async function ensureOrfoHeadwords({ root = ROOT, log = console.log } = {}) {
  const cachePath = path.join(root, ORFO_HEADWORDS);
  if (fs.existsSync(cachePath) && fs.statSync(cachePath).size > 0) return true;
  const mayFetch = process.env.CI === 'true' || process.env.YAZI_FETCH_ORFO === '1';
  if (!mayFetch) {
    log('build:web — orfoqrafiya headwords cache yoxdur; kompakt lüğət yalnız committed data ilə qurulur (CI-da avtomatik endirilir, lokal üçün YAZI_FETCH_ORFO=1).');
    return false;
  }
  try {
    const parquetPath = path.join(root, ORFO_PARQUET);
    if (!fs.existsSync(parquetPath) || fs.statSync(parquetPath).size === 0) {
      const res = await fetch(ORFO_URL, {
        headers: { 'user-agent': 'Yazi/1.0 compact dictionary build' },
        signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      fs.mkdirSync(path.dirname(parquetPath), { recursive: true });
      fs.writeFileSync(parquetPath, Buffer.from(await res.arrayBuffer()));
    }
    const { parquetReadObjects } = await import('hyparquet');
    const buf = fs.readFileSync(parquetPath);
    const rows = await parquetReadObjects({
      file: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    });
    const words = rows.map((r) => r.words).filter((w) => typeof w === 'string');
    fs.writeFileSync(cachePath, `${words.join('\n')}\n`, 'utf8');
    log(`build:web — orfoqrafiya headwords: ${words.length} söz cache-ləndi`);
    return true;
  } catch (err) {
    log(`build:web — orfoqrafiya headwords endirilə bilmədi (${err.message}); committed data ilə davam olunur.`);
    return false;
  }
}

// ------------------------------------------------------------------- build

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dst);
    else if (entry.isFile()) fs.copyFileSync(src, dst);
  }
}

/**
 * Generate icons + client lib into `publicDir`, then assemble the static
 * site into `distDir`. Exported for tests (temp dirs).
 */
export function buildWeb({
  root = ROOT,
  publicDir = path.join(root, 'public'),
  distDir = path.join(root, 'dist-web'),
} = {}) {
  const iconsDir = path.join(publicDir, 'icons');
  fs.mkdirSync(iconsDir, { recursive: true });
  for (const icon of ICONS) {
    const png = encodePng(icon.size, iconPixel({ maskable: icon.maskable }));
    fs.writeFileSync(path.join(iconsDir, icon.file), png);
  }

  for (const rel of CLIENT_MODULES) {
    const dst = path.join(publicDir, 'lib', rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(root, 'src', rel), dst);
  }

  const dict = buildCompactDictionary({ root });
  const dictDst = path.join(publicDir, COMPACT_DICT_REL);
  fs.mkdirSync(path.dirname(dictDst), { recursive: true });
  fs.writeFileSync(dictDst, dict.text, 'utf8');

  fs.rmSync(distDir, { recursive: true, force: true });
  copyTree(publicDir, distDir);
  return {
    icons: ICONS.length,
    modules: CLIENT_MODULES.length,
    distDir,
    dictWords: dict.words,
    dictBytes: Buffer.byteLength(dict.text, 'utf8'),
    dictOrfo: dict.orfo,
  };
}

const isMain = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await ensureOrfoHeadwords();
  const { icons, modules, dictWords, dictBytes, dictOrfo } = buildWeb();
  console.log(`build:web — ${icons} icons, ${modules} client modules, dist-web/ assembled`);
  console.log(`build:web — compact dictionary: ${dictWords} words, ${(dictBytes / 1024).toFixed(0)} KB${dictOrfo ? ' (orfoqrafiya headwords daxil)' : ' (orfoqrafiya headwords olmadan)'}`);
}
