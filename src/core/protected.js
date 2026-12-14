// src/core/protected.js
//
// Spans no checker layer may touch: URLs and e-mail addresses. Pure JS, no
// Node imports — this module is shared verbatim with the browser bundle
// (scripts/build-web.mjs copies it into public/lib/), so the offline
// rules-only check in the PWA/Android shell protects exactly the same
// spans as the server.

/**
 * URL and e-mail spans in `text`, as {start, end} UTF-16 offsets.
 * @param {string} text
 * @returns {Array<{start:number,end:number}>}
 */
export function autoProtectedSpans(text) {
  const spans = [];
  if (!text) return spans;
  for (const m of text.matchAll(/[a-z][a-z0-9+.-]*:\/\/[^\s<>()"']+/giu)) {
    spans.push({ start: m.index, end: m.index + m[0].length });
  }
  for (const m of text.matchAll(/[^\s@<>()"',;]+@[^\s@<>()"',;]+\.[a-z]{2,}/giu)) {
    spans.push({ start: m.index, end: m.index + m[0].length });
  }
  return spans;
}
