// Helpers for the small `summary` object every read-only command (validate, query, preview) returns next to its (possibly huge)
// result: counts, the first few findings with coordinates, the numbers that were asked for. The envelope keeps it inline when the
// full result is spilled into out/last-result.json, so an agent can answer "ok? how many? where?" without opening that file.

import { SUMMARY_MAX_CHARS } from '../cli/summary.js';

/** The budget of a summary in JSON characters (about 2 KB): the envelope's own limit (cli/summary.js capSummary), so a summary that fits here is never cut down to its scalar fields there. */
export { SUMMARY_MAX_CHARS };

const size = (v) => JSON.stringify(v).length;

function cutStrings(value, max) {
  if (typeof value === 'string') return value.length > max ? `${value.slice(0, max - 3)}...` : value;
  if (Array.isArray(value)) return value.map((v) => cutStrings(v, max));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cutStrings(v, max)]));
  return value;
}

/** Halves every array longer than `min` (keeps at least `min` entries); true when something changed. */
function halveArrays(value, min) {
  let changed = false;
  const walk = (v) => {
    if (Array.isArray(v)) {
      if (v.length > min) {
        v.length = Math.max(min, Math.ceil(v.length / 2));
        changed = true;
      }
      v.forEach(walk);
    } else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(value);
  return changed;
}

/**
 * Makes a summary fit `maxChars` of JSON (the polite version of the envelope's capSummary, which would drop every non-scalar field):
 * long strings are cut, arrays are halved (never below one entry), and as a last resort the largest top-level value is dropped (its key is listed in `droppedKeys`). A summary that already fits is returned untouched
 * (the same object); otherwise a trimmed deep copy with `trimmed: true`.
 * @template T
 * @param {T} summary a plain JSON object
 * @param {{ maxChars?: number, keep?: string[] }} [opts] `keep`: top-level keys that are never dropped
 * @returns {T}
 */
export function fitSummary(summary, { maxChars = SUMMARY_MAX_CHARS, keep = [] } = {}) {
  if (size(summary) <= maxChars) return summary;
  let out = cutStrings(JSON.parse(JSON.stringify(summary)), 160);
  out.trimmed = true;
  while (size(out) > maxChars && halveArrays(out, 1)) { /* keep halving */ }
  if (size(out) > maxChars) out = cutStrings(out, 60);
  const dropped = [];
  while (size(out) > maxChars) {
    const candidates = Object.keys(out).filter((k) => !keep.includes(k) && k !== 'trimmed' && k !== 'droppedKeys');
    if (candidates.length === 0) break;
    const biggest = candidates.reduce((a, b) => (size(out[b]) > size(out[a]) ? b : a));
    delete out[biggest];
    dropped.push(biggest);
    out.droppedKeys = dropped;
  }
  return out;
}

/** "x,y" of a located entry for compact text lines. */
export const at = (e) => (e && Number.isFinite(e.x) && Number.isFinite(e.y) ? `${Math.round(e.x)},${Math.round(e.y)}` : '?');
