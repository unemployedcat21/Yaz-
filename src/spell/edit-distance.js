// src/spell/edit-distance.js
//
// Damerau–Levenshtein with an early exit. Used to rank suggestions and to
// decide whether an unknown word is a "close" typo (high confidence) or a
// distant unknown word (only offered as a low-confidence suggestion).

/**
 * Optimal string alignment distance, bailing out above `max`.
 * @returns {number} the distance, or `max + 1` when it exceeds `max`
 */
export function distance(a, b, max = 2) {
  const s = Array.from(String(a ?? ''));
  const t = Array.from(String(b ?? ''));
  if (s === t) return 0;
  if (Math.abs(s.length - t.length) > max) return max + 1;
  if (!s.length) return t.length;
  if (!t.length) return s.length;

  let prevPrev = new Array(t.length + 1).fill(0);
  let prev = new Array(t.length + 1);
  let curr = new Array(t.length + 1);
  for (let j = 0; j <= t.length; j += 1) prev[j] = j;

  for (let i = 1; i <= s.length; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= t.length; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      let value = Math.min(
        prev[j] + 1, // delete
        curr[j - 1] + 1, // insert
        prev[j - 1] + cost, // substitute
      );
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
        value = Math.min(value, prevPrev[j - 2] + 1); // transposition
      }
      curr[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return max + 1;
    const rotated = prevPrev;
    prevPrev = prev;
    prev = curr;
    curr = rotated;
  }

  const result = prev[t.length];
  return result > max ? max + 1 : result;
}

/** True when the two strings are within `max` edits. */
export function within(a, b, max = 1) {
  return distance(a, b, max) <= max;
}
