import { createHash } from 'node:crypto';

/**
 * sha256 of a string (utf8) or byte buffer, as lowercase hex.
 * @param {string|Uint8Array} data
 * @returns {string}
 */
export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Stable JSON: object keys sorted recursively, no whitespace. Use it whenever a hash must not depend on
 * key insertion order. (Map files themselves are NOT hashed through this: their bytes are the contract.)
 * @param {unknown} value
 * @returns {string}
 */
export function stableStringify(value) {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortKeys(value[key]);
    return out;
  }
  return value;
}
