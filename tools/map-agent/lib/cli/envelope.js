// The result envelope every command returns (CLI prints it as ONE JSON object on stdout, the later MCP wrapper
// returns the same object as tool text):
//
//   { ok, command, map, rev, result, diagnostics[], artifacts[] }
//
// Output hygiene: stdout JSON is ASCII-only (non-ASCII becomes \uXXXX escapes, still valid JSON) because the
// Windows console and the Bash tool mangle other characters; an envelope longer than ~20k characters is written
// in full to a file and the printed envelope carries a summary plus that path; a command's own compact
// `result.summary` (cli/summary.js) stays inline next to it, so "did it work, how many errors, the first findings"
// never needs the file.

import * as fsx from '../kernel/fsStore.js';
import { diag, countByLevel, unicodeEscape } from '../kernel/diagnostics.js';
import { capSummary, SUMMARY_MAX_CHARS } from './summary.js';

export const MAX_INLINE_CHARS = 20000;
const KEPT_DIAGNOSTICS = 20;
const KEPT_ARTIFACTS = 20;

/**
 * @typedef {object} Envelope
 * @property {boolean} ok false when the command failed (an error-level diagnostic is present)
 * @property {string} command
 * @property {string|null} map map id, null for map-less commands
 * @property {number|null} rev map revision after the command, null when there is no working copy
 * @property {unknown} result command-specific payload (null on failure)
 * @property {import('../kernel/diagnostics.js').Diagnostic[]} diagnostics
 * @property {import('../commands/_registry.js').Artifact[]} artifacts
 */

/** @returns {Envelope} */
export function makeEnvelope({ ok, command, map = null, rev = null, result = null, diagnostics = [], artifacts = [] }) {
  return { ok, command, map, rev, result, diagnostics, artifacts };
}

/** Pretty (2-space) JSON with every non-ASCII character escaped. */
export function toAsciiJson(value) {
  return JSON.stringify(value, null, 2).replace(/[\u0080-￿]/g, unicodeEscape);
}

function describeKey(value) {
  if (Array.isArray(value)) return `array(${value.length})`;
  if (value && typeof value === 'object') return `object(${Object.keys(value).length} keys)`;
  if (typeof value === 'string') return `string(${value.length})`;
  return String(value);
}

/**
 * Serialises the envelope; when the text exceeds `maxInline` characters writes the full text to
 * `lastResultPath` and returns a summary envelope instead.
 * @param {Envelope} envelope
 * @param {{ maxInline?: number, lastResultPath: string }} opts
 * @returns {{ envelope: Envelope, text: string, truncated: boolean }}
 */
export function limitEnvelope(envelope, { maxInline = MAX_INLINE_CHARS, lastResultPath }) {
  const text = toAsciiJson(envelope);
  if (text.length <= maxInline) return { envelope, text, truncated: false };
  try {
    fsx.writeFileAtomic(lastResultPath, text);
  } catch {
    return { envelope, text, truncated: false }; // cannot spill to disk: print everything rather than lose it
  }
  const errorsFirst = [...envelope.diagnostics].sort((a, b) => ({ error: 0, warn: 1, info: 2 })[a.level] - ({ error: 0, warn: 1, info: 2 })[b.level]);
  const shown = errorsFirst.slice(0, KEPT_DIAGNOSTICS);
  const own = envelope.result && typeof envelope.result === 'object' && !Array.isArray(envelope.result) ? envelope.result.summary : undefined;
  const kept = typeof own === 'string' ? own.slice(0, SUMMARY_MAX_CHARS) : own && typeof own === 'object' ? capSummary(own) : undefined;
  const summary = {
    truncated: true,
    chars: text.length,
    path: lastResultPath,
    resultKeys: envelope.result && typeof envelope.result === 'object' ? Object.fromEntries(Object.entries(envelope.result).map(([k, v]) => [k, describeKey(v)])) : describeKey(envelope.result),
    diagnosticCounts: countByLevel(envelope.diagnostics),
    ...(kept !== undefined ? { summary: kept } : {}),
  };
  const limited = makeEnvelope({
    ...envelope,
    result: summary,
    diagnostics: [
      ...shown,
      diag('CLI-101', `result is ${text.length} characters; the full result was written to ${lastResultPath}`, { where: { kind: 'file', name: 'last-result.json' } }),
    ],
    artifacts: [...envelope.artifacts.slice(0, KEPT_ARTIFACTS), { kind: 'full-result', path: lastResultPath, bytes: Buffer.byteLength(text) }],
  });
  return { envelope: limited, text: toAsciiJson(limited), truncated: true };
}
