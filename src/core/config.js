// src/core/config.js
//
// One place that reads .env + config.json + defaults, and reports which
// network features are actually enabled (the UI badge is derived from here).

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Project root (…/webapp). */
export const ROOT = path.resolve(__dirname, '..', '..');

export const PATHS = {
  root: ROOT,
  dict: path.join(ROOT, 'dict'),
  rules: path.join(ROOT, 'rules'),
  prompts: path.join(ROOT, 'prompts'),
  feedback: path.join(ROOT, 'feedback'),
  public: path.join(ROOT, 'public'),
  tests: path.join(ROOT, 'tests'),
  fixtures: path.join(ROOT, 'tests', 'fixtures'),
  personalDictionary: path.join(ROOT, 'dictionary.txt'),
  styleIgnore: path.join(ROOT, 'dict', 'style-ignore.json'),
  azleksCache: path.join(ROOT, 'dict', 'azleks-cache.json'),
  wordlist: path.join(ROOT, 'dict', 'az-wordlist.txt'),
  wordFreq: path.join(ROOT, 'dict', 'az-wordfreq.tsv'),
  coreWords: path.join(ROOT, 'dict', 'core-words.txt'),
  config: path.join(ROOT, 'config.json'),
  hunspellAff: path.join(ROOT, 'dict', 'az.aff'),
  hunspellDic: path.join(ROOT, 'dict', 'az.dic'),
  sources: path.join(ROOT, 'dict', 'SOURCES.md'),
  trusted: path.join(ROOT, 'dict', 'trusted-words.txt'),
};

export const MODES = Object.freeze(['email', 'book', 'formal', 'casual']);
export const PICKINESS = Object.freeze(['light', 'normal', 'strict']);
export const PICKINESS_PER_PARAGRAPH = Object.freeze({ light: 2, normal: 5, strict: 10 });

let envLoaded = false;

export function loadEnv() {
  if (envLoaded) return;
  envLoaded = true;
  const envPath = path.join(ROOT, '.env');
  // override:false — real environment variables win over .env
  dotenv.config({ path: envPath, override: false, quiet: true });
}

function bool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  const v = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  return fallback;
}

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Read the local UI settings file (never fails). */
export function readLocalConfig() {
  try {
    const raw = fs.readFileSync(PATHS.config, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Merge-and-write the local UI settings file. */
export function writeLocalConfig(patch) {
  const current = readLocalConfig();
  const next = { ...current, ...patch };
  try {
    fs.writeFileSync(PATHS.config, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  } catch {
    /* settings are a convenience; never break a check because of them */
  }
  return next;
}

function detectProvider(env) {
  const explicit = String(env.LLM_PROVIDER ?? '').trim().toLowerCase();
  if (explicit === 'none' || explicit === 'off') return 'none';
  if (explicit === 'openai') return env.OPENAI_API_KEY ? 'openai' : 'none';
  if (explicit === 'anthropic') return env.ANTHROPIC_API_KEY ? 'anthropic' : 'none';
  // auto-detect when LLM_PROVIDER is unset
  if (env.ANTHROPIC_API_KEY) return 'anthropic';
  if (env.OPENAI_API_KEY) return 'openai';
  return 'none';
}

/**
 * Full resolved configuration.
 * @param {object} [overrides] e.g. { llm: true } from CLI flags
 */
export function getConfig(overrides = {}) {
  loadEnv();
  const env = process.env;
  const local = readLocalConfig();

  const provider = detectProvider(env);
  const apiKey = provider === 'openai' ? env.OPENAI_API_KEY : provider === 'anthropic' ? env.ANTHROPIC_API_KEY : '';
  const model = String(env.MODEL ?? '').trim()
    || (provider === 'openai' ? 'gpt-4o-mini' : provider === 'anthropic' ? 'claude-sonnet-4-5' : '');

  const llmAvailable = provider !== 'none' && Boolean(apiKey);
  const llmEnabled = llmAvailable && overrides.llm !== false;

  const mode = MODES.includes(overrides.mode) ? overrides.mode : MODES.includes(local.mode) ? local.mode : MODES.includes(env.DEFAULT_MODE) ? env.DEFAULT_MODE : 'email';
  const pickiness = PICKINESS.includes(overrides.pickiness) ? overrides.pickiness : PICKINESS.includes(local.pickiness) ? local.pickiness : PICKINESS.includes(env.DEFAULT_PICKINESS) ? env.DEFAULT_PICKINESS : 'normal';

  const azleksEnv = bool(env.AZLEKS_LOOKUP, true); // on by default; UI toggle + env can disable
  const azleksEnabled = overrides.azleks === true ? true : overrides.azleks === false ? false : azleksEnv;

  const languageToolUrl = String(env.LANGUAGETOOL_URL ?? '').trim();

  return {
    port: num(env.PORT, 7317),
    host: '127.0.0.1',
    llm: {
      available: llmAvailable,
      enabled: llmEnabled,
      provider,
      model,
      apiKey,
      baseUrl: String(env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').trim(),
      verify: bool(env.VERIFY_LLM, true),
      timeoutMs: num(env.LLM_TIMEOUT_MS, 45000),
    },
    azleks: {
      enabled: azleksEnabled,
      // Politeness defaults from azleks.az/robots.txt (see README): one
      // request at a time, >= 2 s apart. Enrichment runs in the background,
      // so this never delays the local check result.
      concurrency: Math.max(1, Math.min(2, num(env.AZLEKS_CONCURRENCY, 1))),
      minDelayMs: num(env.AZLEKS_MIN_DELAY_MS, 2000),
      timeoutMs: num(env.AZLEKS_TIMEOUT_MS, 5000),
      maxPerCheck: num(env.AZLEKS_MAX_PER_CHECK, 5),
      userAgent: String(env.AZLEKS_USER_AGENT ?? 'Yazi/1.0 (personal Azerbaijani checker; low-rate, cached)'),
      baseUrl: 'https://azleks.az',
    },
    languageTool: {
      enabled: Boolean(languageToolUrl) && overrides.languageTool !== false,
      url: languageToolUrl,
      lang: String(env.LANGUAGETOOL_LANG ?? 'az').trim(),
    },
    rules: {
      enabled: overrides.rules !== false && bool(env.RULES_ENABLED, true),
      spaceBefore: bool(env.RULES_SPACE_BEFORE, true),
      spaceAfter: bool(env.RULES_SPACE_AFTER, true),
      doubleSpace: bool(env.RULES_DOUBLE_SPACE, true),
      repeated: bool(env.RULES_REPEATED_PUNCTUATION, true),
      capitalization: bool(env.RULES_CAPITALIZATION, true),
      finalPeriod: bool(env.RULES_FINAL_PERIOD, true),
      comma: bool(env.RULES_COMMA_SUGGESTIONS, true),
    },
    style: {
      enabled: overrides.style !== false && bool(env.STYLE_ENABLED, true),
      repeatedWord: bool(env.STYLE_REPEATED_WORD, true),
      wordiness: bool(env.STYLE_WORDINESS, true),
      longSentence: bool(env.STYLE_LONG_SENTENCE, true),
      longSentenceWords: num(env.STYLE_LONG_SENTENCE_WORDS, 32),
    },
    mode,
    pickiness,
    perParagraph: PICKINESS_PER_PARAGRAPH[pickiness],
  };
}

/**
 * Which optional network features are live, for the UI badge.
 * @returns {{label:string, local:boolean, llm:boolean, azleks:boolean}}
 */
export function networkStatus(config) {
  const cfg = config ?? getConfig();
  const llm = Boolean(cfg.llm?.enabled);
  const azleks = Boolean(cfg.azleks?.enabled);
  const parts = [];
  if (llm) parts.push('LLM on');
  if (azleks) parts.push('AZLEKS lookup on');
  const label = parts.length ? parts.join(' · ') : 'Local only';
  return { label, local: parts.length === 0, llm, azleks };
}
