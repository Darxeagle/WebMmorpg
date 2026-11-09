// "Did you mean ...": the closest candidate to a mistyped name, for hints on unknown references, ops and fields.
// Pure and deterministic (ties go to the earlier candidate).

/** Levenshtein distance of two strings (small inputs only). */
export function editDistance(a, b) {
  if (a === b) return 0;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length];
}

/**
 * @param {string} name what was typed
 * @param {Iterable<string>} candidates the names that exist
 * @param {{ maxDistance?: number }} [opts] default: 2 (1 for names shorter than 5 characters)
 * @returns {string|null} the closest candidate (a case-insensitive match always wins), or null when nothing is close
 */
export function closestName(name, candidates, { maxDistance } = {}) {
  const typed = String(name).toLowerCase();
  const limit = maxDistance ?? (typed.length < 5 ? 1 : 2);
  let best = null;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || candidate === name) continue;
    const d = editDistance(typed, candidate.toLowerCase());
    if (d < bestDistance) {
      best = candidate;
      bestDistance = d;
    }
  }
  return best !== null && bestDistance <= limit ? best : null;
}
