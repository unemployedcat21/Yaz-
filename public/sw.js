// Yazı service worker — offline app shell only.
//
// What it does: caches the static shell (page, styles, UI logic, the
// on-device client checker and its modules, the compact dictionary,
// manifest, icons) so the installed PWA opens with no network and still
// checks spelling + punctuation + style on-device.
// What it never does: cache /api/* (check results and AZLEKS answers are
// live data) or any non-GET request. Only AZLEKS needs the server.

'use strict';

const CACHE = 'yazi-shell-v4';
const SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.webmanifest',
  './icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './lib/client-check.js',
  './lib/core/unicode.js',
  './lib/core/issue.js',
  './lib/core/merge.js',
  './lib/core/protected.js',
  './lib/layers/rules.js',
  './lib/layers/style.js',
  './lib/layers/spelling.js',
  './lib/spell/restore.js',
  './lib/spell/morphology.js',
  './lib/spell/compact-dict.js',
  './dict/az-compact.txt',
  './editor-core.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      // One missing generated file must not kill the whole install.
      .then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return; // never cache POST /api/*
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // live data, network only

  if (request.mode === 'navigate') {
    // Network first for the page itself, shell from cache when offline.
    event.respondWith(
      fetch(request).catch(() => caches.match('./index.html')),
    );
    return;
  }

  // Code assets (JS/CSS/HTML): network first so an updated app never
  // runs yesterday's shell; cache is only the offline fallback.
  // Heavy stable assets (dictionary, icons): cache first + refresh.
  const isCode = /\.(?:js|css|html|webmanifest)$/.test(url.pathname);
  event.respondWith(
    caches.match(request).then((cached) => {
      const refresh = fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return res;
        })
        .catch(() => cached);
      return isCode ? refresh.then((res) => res || cached) : (cached || refresh);
    }),
  );
});
