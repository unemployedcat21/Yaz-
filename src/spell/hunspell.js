// src/spell/hunspell.js
//
// A small, bounded Hunspell (.aff/.dic) reader and affix expander.
//
// Why not nspell / nodehun?
//   * The Azerbaijani az.dic carries self-referential continuation flags
//     (`SFX V1 0 dır/V1 .`), which makes nspell recurse until the stack dies.
//   * nodehun needs a native build; the target machine is a plain Windows 11
//     laptop and we do not want a C++ toolchain in the setup path.
//
// Our expander is deliberately conservative: depth-limited, cycle-guarded and
// capped per stem, so a hostile or sloppy dictionary can never hang the app.
// We only need a *word set* plus frequencies — not perfect Hunspell parity.

const EMPTY = '';

function stripZero(s) {
  return s === '0' || s === '' ? EMPTY : s;
}

/** Turn a Hunspell affix condition into an anchored RegExp. */
function condToRegex(pattern, type) {
  if (!pattern || pattern === '.') return null; // "any" — no constraint
  let p = '';
  for (const ch of pattern) {
    if (ch === '[' || ch === ']' || ch === '^') p += ch;
    else if (ch === '-') p += '\\-';
    else if (ch === '.') p += '.';
    else p += ch.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
  }
  try {
    return new RegExp(type === 'SFX' ? `${p}$` : `^${p}`, 'u');
  } catch {
    return null; // malformed condition → treat as "any"
  }
}

/** Split a flag string into individual flags according to FLAG mode. */
export function splitFlags(flagString, mode = 'long') {
  if (!flagString) return [];
  if (mode === 'num') return flagString.split(',').filter(Boolean);
  if (mode === 'utf8') return Array.from(flagString);
  // 'long' — two-character flags, e.g. "N1O2" -> [N1, O2]
  const out = [];
  for (let i = 0; i + 1 < flagString.length; i += 2) out.push(flagString.slice(i, i + 2));
  return out;
}

/**
 * Parse an .aff file.
 * @param {string} text
 * @returns {{flagMode:string, rulesByFlag:Map<string, Array>, tryChars:string, rep:Array<[string,string]>, map:Array<string[]>}}
 */
export function parseAff(text) {
  const rulesByFlag = new Map();
  let flagMode = 'long';
  let tryChars = '';
  const rep = [];
  const map = [];

  for (const rawLine of String(text ?? '').split('\n')) {
    const hashAt = rawLine.search(/\s#/);
    const line = (hashAt >= 0 ? rawLine.slice(0, hashAt) : rawLine).trim();
    if (!line) continue;
    const fields = line.split(/\s+/);
    const head = fields[0];

    if (head === 'FLAG') {
      flagMode = fields[1] || 'long';
      continue;
    }
    if (head === 'TRY') {
      tryChars += fields.slice(1).join('');
      continue;
    }
    if (head === 'REP') {
      if (fields.length >= 3 && fields[1] !== '0' && /^\d+$/.test(fields[1]) === false) {
        rep.push([fields[1], fields[2]]);
      } else if (fields.length >= 3 && !/^\d+$/.test(fields[2])) {
        rep.push([fields[1], fields[2]]);
      }
      continue;
    }
    if (head === 'MAP') {
      const group = fields.slice(2).join('');
      if (group && !/^\d+$/.test(group)) map.push(Array.from(group));
      continue;
    }
    if (head !== 'SFX' && head !== 'PFX') continue;

    const flag = fields[1];
    if (!flag || flag.length > 4) continue;
    // Header form: "SFX N1 Y 44" (cross-product flag + rule count)
    if (fields.length >= 4 && (fields[2] === 'Y' || fields[2] === 'N') && /^\d+$/.test(fields[3])) {
      if (!rulesByFlag.has(flag)) rulesByFlag.set(flag, []);
      continue;
    }
    const strip = stripZero(fields[2] ?? '0');
    const addField = stripZero(fields[3] ?? '0');
    const condition = fields[4] ?? '.';

    let add = addField;
    let cont = [];
    const slash = addField.indexOf('/');
    if (slash >= 0) {
      add = addField.slice(0, slash);
      cont = splitFlags(addField.slice(slash + 1), flagMode);
    }

    const rule = {
      type: head,
      flag,
      strip,
      add,
      condition,
      condRe: condToRegex(condition, head),
      cont,
    };
    const list = rulesByFlag.get(flag);
    if (list) list.push(rule);
    else rulesByFlag.set(flag, [rule]);
  }

  return { flagMode, rulesByFlag, tryChars, rep, map };
}

/**
 * Parse a .dic file.
 * @param {string} text
 * @param {string} flagMode
 * @returns {Map<string, string[]>} stem -> flags
 */
export function parseDic(text, flagMode = 'long') {
  const map = new Map();
  const lines = String(text ?? '').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i].replace(/\r$/, '');
    if (!line.trim()) continue;
    if (i === 0 && /^\d+$/.test(line.trim())) continue; // word count
    const slash = line.indexOf('/');
    let word = slash >= 0 ? line.slice(0, slash) : line;
    const flags = slash >= 0 ? splitFlags(line.slice(slash + 1), flagMode) : [];
    word = word.trim().normalize('NFC');
    if (!word) continue;
    const existing = map.get(word);
    if (existing) map.set(word, [...new Set([...existing, ...flags])]);
    else map.set(word, flags);
  }
  return map;
}

/** Does `word` satisfy the rule's condition? */
function matchesCondition(rule, word) {
  if (!rule.condRe) return true;
  return rule.condRe.test(word);
}

/** Apply one affix rule to a word. Returns null if not applicable. */
function applyRule(rule, word) {
  if (word.length <= rule.strip.length) return null;
  if (rule.strip) {
    if (rule.type === 'SFX') {
      if (!word.endsWith(rule.strip)) return null;
    } else if (!word.startsWith(rule.strip)) return null;
  }
  if (rule.type === 'SFX') return word.slice(0, word.length - rule.strip.length) + rule.add;
  return rule.add + word.slice(rule.strip.length);
}

/**
 * Expand every stem through the affix rules into a flat word set.
 *
 * Bounded three ways: `maxDepth`, `maxFormsPerStem`, and a visited set keyed on
 * (form, continuation flags). The visited set is what makes the az dictionary's
 * self-referential `dır/V1` safe.
 *
 * @param {Map<string,string[]>} dicMap
 * @param {Map<string,Array>} rulesByFlag
 * @param {{maxDepth?:number, maxFormsPerStem?:number}} [opts]
 * @returns {Set<string>}
 */
export function expandForms(dicMap, rulesByFlag, opts = {}) {
  const { maxDepth = 4, maxFormsPerStem = 400 } = opts;
  const out = new Set();

  for (const [stem, flags] of dicMap) {
    out.add(stem);
    if (!flags.length) continue;

    let produced = 1;
    const visited = new Set([`${stem}\u0000${flags.join(',')}`]);
    const queue = [{ word: stem, flags, depth: 0 }];

    while (queue.length) {
      const { word, flags: currentFlags, depth } = queue.shift();
      if (depth >= maxDepth) continue;

      for (const flag of currentFlags) {
        const rules = rulesByFlag.get(flag);
        if (!rules) continue;
        for (const rule of rules) {
          if (!matchesCondition(rule, word)) continue;
          const next = applyRule(rule, word);
          if (!next || next === word) continue;
          if (next.length < 2 || next.length > 48) continue;

          const nextFlags = rule.cont;
          const key = `${next}\u0000${nextFlags.join(',')}`;
          if (visited.has(key)) continue;
          visited.add(key);

          if (!out.has(next)) produced += 1;
          out.add(next);
          if (produced >= maxFormsPerStem) break;
          if (nextFlags.length) queue.push({ word: next, flags: nextFlags, depth: depth + 1 });
        }
        if (produced >= maxFormsPerStem) break;
      }
      if (produced >= maxFormsPerStem) break;
    }
  }

  return out;
}

/**
 * One-shot helper: parse both files and expand.
 * @param {string} affText
 * @param {string} dicText
 * @param {{maxDepth?:number, maxFormsPerStem?:number}} [opts]
 */
export function buildWordSet(affText, dicText, opts = {}) {
  const aff = parseAff(affText);
  const dic = parseDic(dicText, aff.flagMode);
  const forms = expandForms(dic, aff.rulesByFlag, opts);
  return { aff, dic, forms };
}
