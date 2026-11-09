// The compact inline summary of a command result: CommandReturn.summary (see commands/_registry.js).
//
// A command that can produce a big result also returns `summary`, a small JSON object (about 2 KB at most) that answers
// "did it work, how much, what are the first problems, where?" on its own. The runner puts it first in `result.summary`,
// and the envelope keeps it inline when the full result is too large to print and is written to out/last-result.json, so a
// caller never has to open that file just to learn the verdict.

import { countByLevel } from '../kernel/diagnostics.js';

/** Most characters a summary may take once serialised; a bigger one is reduced to its scalar fields (capSummary). */
export const SUMMARY_MAX_CHARS = 2048;
const MESSAGE_CAP = 140;
const LEVEL_ORDER = { error: 0, warn: 1, info: 2 };

const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 3)}...` : text);

/** The place of a finding in a few keys: kind, name, x, y (what a caller needs to go and look). */
function placeOf(where) {
  if (!where || typeof where !== 'object') return undefined;
  const out = {};
  for (const key of ['kind', 'name', 'index', 'x', 'y']) if (where[key] !== undefined && where[key] !== '') out[key] = where[key];
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * The first findings of a diagnostic list, errors first then warnings (info only when there is nothing else), each reduced to
 * level, code, a clipped message, how many findings it stands for and where it is.
 * @param {import('../kernel/diagnostics.js').Diagnostic[]} diagnostics
 * @param {number} [limit]
 */
export function firstFindings(diagnostics, limit = 5) {
  const ranked = diagnostics.map((d, i) => ({ d, i })).sort((a, b) => LEVEL_ORDER[a.d.level] - LEVEL_ORDER[b.d.level] || a.i - b.i);
  const pool = ranked.some((r) => r.d.level !== 'info') ? ranked.filter((r) => r.d.level !== 'info') : ranked;
  return pool.slice(0, limit).map(({ d }) => ({
    level: d.level,
    code: d.code,
    message: clip(d.message, MESSAGE_CAP),
    ...(d.count !== undefined ? { count: d.count } : {}),
    ...(placeOf(d.where) ? { where: placeOf(d.where) } : {}),
  }));
}

/** { error, warn, info } counts, counting an aggregated diagnostic as the findings it stands for. @param {import('../kernel/diagnostics.js').Diagnostic[]} diagnostics */
export function findingCounts(diagnostics) {
  const counts = countByLevel(diagnostics);
  for (const d of diagnostics) if (d.count !== undefined && d.count > 1) counts[d.level] += d.count - 1;
  return counts;
}

/**
 * Keeps a summary small: a summary that serialises to more than `max` characters is cut down to its scalar fields (the
 * rest is in the full result), plus a marker. Never throws.
 * @param {object} summary
 * @param {number} [max]
 */
export function capSummary(summary, max = SUMMARY_MAX_CHARS) {
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return summary;
  let text;
  try {
    text = JSON.stringify(summary);
  } catch {
    return { note: 'summary could not be serialised' };
  }
  if (text.length <= max) return summary;
  const scalars = Object.fromEntries(Object.entries(summary).filter(([, v]) => v === null || ['string', 'number', 'boolean'].includes(typeof v)));
  return { ...scalars, summaryTooLarge: true };
}

/**
 * Puts a summary first in a command result: { summary, ...result }. A result that is not a plain object (an array, a
 * string) cannot carry one and is returned unchanged; no result becomes { summary }.
 * @param {unknown} result
 * @param {object|undefined} summary
 */
export function withSummary(result, summary) {
  if (summary === undefined) return result;
  const capped = capSummary(summary);
  if (result === null || result === undefined) return { summary: capped };
  if (typeof result !== 'object' || Array.isArray(result)) return result;
  const rest = { ...result };
  delete rest.summary; // the returned summary wins over a key the command put in its result itself
  return { summary: capped, ...rest };
}
