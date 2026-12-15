// src/client-check.js
//
// The honest on-device fallback for the PWA / Android shell, where there is
// no Node server: strict punctuation rules + deterministic style only. The rules layer is pure
// JS (no dictionary, no network), so it runs identically in the browser.
// Spelling needs the 1.74M-form wordlist and AZLEKS needs the server —
// neither is faked here; the UI labels this mode clearly and the full
// check takes over again whenever /api/check is reachable.
//
// scripts/build-web.mjs copies this file plus its import chain into
// public/lib/ (same relative layout), so imports below resolve both in
// the repo (tests) and in the browser bundle.

import { nfc } from './core/unicode.js';
import { mergeIssues, countByType } from './core/merge.js';
import { checkRules } from './layers/rules.js';
import { checkStyle } from './layers/style.js';

/**
 * Rules-only check, same result shape as checkLocal() in src/check.js
 * minus spelling/AZLEKS.
 * @param {string} rawText
 * @param {{rules?: object, style?: object}} [options]
 */
export function checkRulesOnly(rawText, options = {}) {
  const text = nfc(String(rawText ?? ''));
  const issues = mergeIssues([
    ...checkRules(text, { rules: options.rules }),
    ...checkStyle(text, { style: options.style }),
  ], { text });
  return {
    text,
    issues,
    counts: countByType(issues),
    mode: 'rules-only',
    dictionary: { degraded: true, size: 0, source: 'none' },
    enrichable: 0,
  };
}
