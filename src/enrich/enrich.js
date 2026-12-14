// src/enrich/enrich.js
//
// The swappable "second opinion" seam.
//
// The local check (spelling + rules) is synchronous and instant. Anything
// slower — today the AZLEKS dictionary lookup, tomorrow possibly a
// lightweight local model (llama.cpp / Ollama) — plugs in here as a
// *provider* and enriches already-produced issues in the background.
// The check pipeline never waits for a provider.
//
// Provider interface (implement this, nothing else changes):
//
//   {
//     name: string,                       // e.g. 'azleks', 'local-model'
//     enabled: boolean,
//     lookupWord(word) -> Promise<{
//       word, found: boolean,
//       suggestions: string[],            // ranked corrections, may be []
//       cached?: boolean,
//     } | null>                           // null = no opinion / failed
//   }
//
// A future local-model provider can ignore lookupWord's dictionary meaning
// and return model suggestions for the same word; enrichIssues() below is
// the only consumer and does not care where suggestions came from.

import { azLower } from '../core/unicode.js';

/**
 * Which spelling issues are worth a second opinion? Only unknown words the
 * local layer could not confidently fix. Known-good text never leaves the
 * machine, and a book chapter sends at most `max` words out.
 */
export function enrichmentCandidates(issues, { max = 5 } = {}) {
  const seen = new Set();
  const out = [];
  for (const issue of issues ?? []) {
    if (issue.type !== 'spelling') continue;
    if (issue.suggestions?.length && issue.confidence >= 0.75) continue;
    const key = azLower(issue.original);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(issue);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Ask a provider about the candidate words and return updated issues.
 * Never throws: a dead network or a broken provider returns the original
 * issues untouched, because enrichment is a bonus, not a dependency.
 *
 * @returns {Promise<{issues:Array, checked:number, enriched:number,
 *   provider:string|null, skipped:boolean}>}
 */
export async function enrichIssues(text, issues, provider, options = {}) {
  const max = options.max ?? 5;
  if (!provider || provider.enabled === false || typeof provider.lookupWord !== 'function') {
    return { issues, checked: 0, enriched: 0, provider: provider?.name ?? null, skipped: true };
  }
  const candidates = enrichmentCandidates(issues, { max });
  if (!candidates.length) {
    return { issues, checked: 0, enriched: 0, provider: provider.name, skipped: false };
  }

  const byWord = new Map();
  await Promise.all(candidates.map(async (issue) => {
    try {
      const result = await provider.lookupWord(issue.original);
      if (result) byWord.set(azLower(issue.original), result);
    } catch {
      /* provider failure = no opinion, keep local result */
    }
  }));

  let enriched = 0;
  const next = issues.map((issue) => {
    if (issue.type !== 'spelling') return issue;
    const result = byWord.get(azLower(issue.original));
    if (!result) return issue;
    if (result.found) {
      // The authority knows this word: the local flag was a false positive.
      enriched += 1;
      return null;
    }
    const fresh = (result.suggestions ?? []).filter(
      (s) => azLower(s) !== azLower(issue.original),
    );
    if (!fresh.length) return issue;
    enriched += 1;
    const suggestions = [...new Set([...fresh, ...(issue.suggestions ?? [])])].slice(0, 4);
    return {
      ...issue,
      suggestions,
      replacement: suggestions[0],
      source: provider.name,
      confidence: Math.max(issue.confidence, 0.8),
      explanation_az: provider.explanation_az ?? 'Yaxın variantlar təklif olunur.',
      meta: { ...(issue.meta ?? {}), enrichedBy: provider.name, cached: Boolean(result.cached) },
    };
  }).filter(Boolean);

  return {
    issues: next,
    checked: candidates.length,
    enriched,
    provider: provider.name,
    skipped: false,
  };
}
