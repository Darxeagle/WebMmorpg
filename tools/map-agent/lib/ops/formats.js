// Static (pre-run) validation of op parameters that the generic schema language cannot express: a param node may
// carry a `format` marker ('point' | 'path' | 'shape' | 'target' | 'smooth' | 'order'); the module that owns the format
// registers its checker here when it is imported (points.js, shapeSpec.js, selectors.js, order.js). Keeping this a registry
// avoids import cycles between those modules.
//
// A checker is (value, path, errors, schemaNode) and pushes { path, message } entries, the same shape as schema
// errors, so the CLI reports `ops[3].shape.rx: expected number, got "abc"` for both kinds.

import { childPath } from '../cli/schema.js';

/**
 * @typedef {{ path: string, message: string }} FormatError
 * @typedef {(value: unknown, path: string, errors: FormatError[], schema: any) => void} FormatChecker
 */

/** @type {Map<string, FormatChecker>} */
const checkers = new Map();

/** @param {string} name @param {FormatChecker} fn */
export function registerFormat(name, fn) {
  checkers.set(name, fn);
}

/**
 * Checks one value against a schema node, descending into arrays (`items`) and objects (`properties`) until a
 * node with a `format` marker is found.
 * @param {any} schema
 * @param {unknown} value
 * @param {string} path
 * @param {FormatError[]} errors
 */
export function checkNode(schema, value, path, errors) {
  if (value === undefined || !schema) return;
  if (schema.format) {
    const fn = checkers.get(schema.format);
    if (!fn) throw new Error(`no checker registered for format "${schema.format}"`);
    fn(value, path, errors, schema);
    return;
  }
  if (schema.type === 'array' && schema.items && Array.isArray(value)) {
    value.forEach((item, i) => checkNode(schema.items, item, childPath(path, i), errors));
  } else if (schema.type === 'object' && schema.properties && value && typeof value === 'object' && !Array.isArray(value)) {
    checkFormats(schema.properties, value, path, errors);
  }
}

/**
 * Runs the format checkers of every param in `props` that is present in `obj`.
 * @param {Record<string, any>} props schema nodes by name
 * @param {Record<string, unknown>} obj
 * @param {string} path
 * @param {FormatError[]} errors
 */
export function checkFormats(props, obj, path, errors) {
  for (const [name, schema] of Object.entries(props)) checkNode(schema, obj[name], childPath(path, name), errors);
}
