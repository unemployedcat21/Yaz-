// src/check.js
//
// The check pipeline, split in two on purpose:
//
//   checkLocal(text)  — synchronous, offline, instant. Spelling + rules + style,
//                       merged. This is what the UI renders immediately.
//   enrich(text, issues) — async second opinion from a provider
//                       (AZLEKS today, a local model tomorrow). Runs in
//                       the background and only ever *updates* results;
//                       nothing waits for it. See src/enrich/enrich.js.

import { nfc } from './core/unicode.js';
import { mergeIssues, countByType } from './core/merge.js';
import { checkSpelling } from './layers/spelling.js';
import { checkRules } from './layers/rules.js';
import { checkStyle } from './layers/style.js';
import { enrichIssues, enrichmentCandidates } from './enrich/enrich.js';

/**
 * @param {object} deps
 * @param {object} deps.wordlist loaded WordList (may be degraded)
 * @param {object} [deps.personal] PersonalDictionary
 * @param {string} [deps.tryChars]
 * @param {object} [deps.config] resolved config from core/config.js
 * @param {object} [deps.provider] enrichment provider (see enrich/enrich.js)
 */
export function createChecker(deps = {}) {
  const { wordlist, personal, tryChars, config = {}, provider = null } = deps;

  function checkLocal(rawText) {
    const started = performance.now();
    const text = nfc(String(rawText ?? ''));
    const spelling = checkSpelling(text, { wordlist, personal, tryChars });
    const rules = checkRules(text, { rules: config.rules });
    const style = checkStyle(text, { style: config.style });
    const issues = mergeIssues([...spelling, ...rules, ...style], { text });
    return {
      text,
      issues,
      counts: countByType(issues),
      dictionary: {
        degraded: Boolean(wordlist?.degraded),
        size: wordlist?.size ?? 0,
        source: wordlist?.source ?? 'none',
      },
      // Words a provider could still help with; the UI uses this to decide
      // whether an enrichment call is worth making at all.
      enrichable: enrichmentCandidates(issues, {
        max: config.azleks?.maxPerCheck ?? 5,
      }).length,
      elapsedMs: Math.round((performance.now() - started) * 10) / 10,
    };
  }

  async function enrich(text, issues) {
    const result = await enrichIssues(nfc(String(text ?? '')), issues ?? [], provider, {
      max: config.azleks?.maxPerCheck ?? 5,
    });
    return { ...result, issues: mergeIssues(result.issues, { text: nfc(String(text ?? '')) }) };
  }

  return { checkLocal, enrich, provider };
}
