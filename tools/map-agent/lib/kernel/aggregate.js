// Aggregation of repeated findings (used by apply for the warnings of one batch): a batch that paints 80 shades over the
// territory edge used to print 80 OPS-101 lines; it now prints one diagnostic per code that carries `count` (how many), `where` (the worst
// instance) and `examples` (up to 3 more places), the shape `diag()` already supports (kernel/diagnostics.js).
//
// "Worst" is decided by a rank the raising site attaches with rankDiagnostic (higher = worse; the territory warning
// ranks by how much of the shape is outside); without a rank the first instance is the worst.

import { diag } from './diagnostics.js';

const MAX_EXAMPLES = 3;
const ranks = new WeakMap();

/** Marks how bad one finding is among findings of its code (higher = worse). Returns the diagnostic. */
export function rankDiagnostic(d, rank) {
  ranks.set(d, rank);
  return d;
}

const rankOf = (d) => ranks.get(d) ?? 0;
const sameSpot = (a, b) => a.kind === b.kind && a.id === b.id && a.x === b.x && a.y === b.y && a.index === b.index && a.name === b.name;

/**
 * Collapses diagnostics of the same code (warn and info only; errors are never merged) into one each.
 * The aggregate sits where the first instance was; a code that occurs once is returned untouched.
 * @param {import('../kernel/diagnostics.js').Diagnostic[]} list
 * @returns {import('../kernel/diagnostics.js').Diagnostic[]}
 */
export function aggregateByCode(list) {
  const groups = new Map();
  for (const d of list) {
    if (d.level === 'error') continue;
    if (!groups.has(d.code)) groups.set(d.code, []);
    groups.get(d.code).push(d);
  }
  const out = [];
  const done = new Set();
  for (const d of list) {
    const group = d.level === 'error' ? null : groups.get(d.code);
    if (!group || group.length < 2) {
      out.push(d);
      continue;
    }
    if (done.has(d.code)) continue;
    done.add(d.code);
    const worst = group.reduce((best, cur) => (rankOf(cur) > rankOf(best) ? cur : best), group[0]);
    const examples = group.filter((x) => x !== worst && !sameSpot(x.where ?? {}, worst.where ?? {})).slice(0, MAX_EXAMPLES).map((x) => x.where);
    out.push(
      diag(worst.code, `${worst.message} [${group.length} findings of this kind; this is the worst, see "examples" for more]`, {
        level: group.some((x) => x.level === 'warn') ? 'warn' : worst.level,
        where: worst.where,
        hint: worst.hint,
        count: group.length,
        examples,
      }),
    );
  }
  return out;
}
