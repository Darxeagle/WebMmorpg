// Tiny schema language + validator (no dependencies). ONE language for everything that takes input:
// command `params` (CLI flags, later MCP inputSchema) and batch-file ops (the ops track declares each op's
// params with the same nodes). Error messages are path-qualified:
//
//     ops[3].points[2].x: expected integer, got "abc"
//
// Schema node:
//   type            'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object' | 'any'
//   required        true: the property must be present (only meaningful inside `properties` / command params)
//   default         value filled in when a non-required property is absent
//   enum            allowed values (any scalar type)
//   min / max       numeric bounds (integer, number), inclusive
//   minLength / maxLength / pattern     strings (pattern = RegExp source)
//   minItems / maxItems / items         arrays (items = schema of every element)
//   properties      objects: { name: schema }; unknown properties are errors unless additionalProperties: true
//   additionalProperties   objects: allow unknown properties (default false when `properties` is given, true otherwise)
//   description     human text (help, MCP)
//   positional      CLI hint on a command param: its position as a bare argument (0-based)
//
// Command `params` is a map { name: schema } and is validated as an object whose `properties` are those schemas.
// The validator never mutates the schema or the input; it returns a copy with defaults applied.

/**
 * @typedef {object} Schema
 * @property {'string'|'integer'|'number'|'boolean'|'array'|'object'|'any'} type
 * @property {boolean} [required]
 * @property {unknown} [default]
 * @property {Array<string|number|boolean>} [enum]
 * @property {number} [min]
 * @property {number} [max]
 * @property {number} [minLength]
 * @property {number} [maxLength]
 * @property {string} [pattern]
 * @property {number} [minItems]
 * @property {number} [maxItems]
 * @property {Schema} [items]
 * @property {Record<string, Schema>} [properties]
 * @property {boolean} [additionalProperties]
 * @property {string} [description]
 * @property {number} [positional]
 *
 * @typedef {{ path: string, message: string }} SchemaError
 */

/** `a.b`, `a[3]`, `a[3].x`. */
export function childPath(parent, key) {
  if (typeof key === 'number') return `${parent}[${key}]`;
  return parent === '' ? key : `${parent}.${key}`;
}

/** "path: message" (an empty path is shown as "args"). */
export function formatError(err) {
  return `${err.path === '' ? 'args' : err.path}: ${err.message}`;
}

function describeValue(value) {
  if (value === null) return 'null';
  if (value === undefined) return 'nothing';
  if (typeof value === 'string') return JSON.stringify(value.length > 40 ? `${value.slice(0, 37)}...` : value);
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object') return 'object';
  return String(value);
}

function typeOk(type, value) {
  switch (type) {
    case 'string': return typeof value === 'string';
    case 'integer': return Number.isInteger(value);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value);
    default: return true;
  }
}

function validateInto(schema, value, path, errors) {
  if (!typeOk(schema.type, value)) {
    errors.push({ path, message: `expected ${schema.type}, got ${describeValue(value)}` });
    return value;
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push({ path, message: `expected one of ${schema.enum.map((v) => JSON.stringify(v)).join(', ')}, got ${describeValue(value)}` });
    return value;
  }
  if (schema.type === 'integer' || schema.type === 'number') {
    if (schema.min !== undefined && value < schema.min) errors.push({ path, message: `expected >= ${schema.min}, got ${value}` });
    if (schema.max !== undefined && value > schema.max) errors.push({ path, message: `expected <= ${schema.max}, got ${value}` });
  } else if (schema.type === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push({ path, message: `expected at least ${schema.minLength} character(s), got ${value.length}` });
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push({ path, message: `expected at most ${schema.maxLength} character(s), got ${value.length}` });
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) errors.push({ path, message: `expected to match /${schema.pattern}/, got ${describeValue(value)}` });
  } else if (schema.type === 'array') {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push({ path, message: `expected at least ${schema.minItems} item(s), got ${value.length}` });
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push({ path, message: `expected at most ${schema.maxItems} item(s), got ${value.length}` });
    if (schema.items) return value.map((item, i) => validateInto(schema.items, item, childPath(path, i), errors));
  } else if (schema.type === 'object' && schema.properties) {
    return validateObject(schema.properties, schema.additionalProperties === true, value, path, errors);
  }
  return value;
}

/**
 * Properties that used to exist and were removed: giving one is an "unknown property" error that says what to do instead (the message starts with UNKNOWN_PROPERTY).
 * Ground materials are gone: a ground zone is a polygon and a colour.
 */
export const UNKNOWN_PROPERTY = 'unknown property';
/** What a designer who still passes a `material` is told (an op param, a shape.set field, a scatter template ...). */
export const MATERIALS_GONE = 'materials are gone: use `color` (see `query palette`)';
export const REMOVED_PROPERTIES = Object.freeze({
  material: MATERIALS_GONE,
});

function validateObject(properties, allowExtra, value, path, errors) {
  const out = allowExtra ? { ...value } : {};
  for (const [name, schema] of Object.entries(properties)) {
    const p = childPath(path, name);
    const v = value[name];
    if (v === undefined) {
      if (schema.required) errors.push({ path: p, message: 'required' });
      else if (schema.default !== undefined) out[name] = schema.default;
      continue;
    }
    out[name] = validateInto(schema, v, p, errors);
  }
  for (const key of Object.keys(value)) {
    if (!(key in properties) && !allowExtra) errors.push({ path: childPath(path, key), message: REMOVED_PROPERTIES[key] ? `${UNKNOWN_PROPERTY}: ${REMOVED_PROPERTIES[key]}` : UNKNOWN_PROPERTY });
  }
  return out;
}

/**
 * Validates `value` against a schema node.
 * @param {Schema} schema
 * @param {unknown} value
 * @param {string} [path] prefix for error paths, e.g. 'ops[3]'
 * @returns {{ ok: boolean, value: any, errors: SchemaError[] }} `value` is a copy with defaults applied
 */
export function validateValue(schema, value, path = '') {
  const errors = [];
  const out = validateInto(schema, value, path, errors);
  return { ok: errors.length === 0, value: out, errors };
}

/**
 * Validates a command's args object against its `params` declaration.
 * @param {Record<string, Schema>} params
 * @param {unknown} args
 * @returns {{ ok: boolean, value: any, errors: SchemaError[] }}
 */
export function validateParams(params, args) {
  const errors = [];
  if (!typeOk('object', args)) return { ok: false, value: args, errors: [{ path: '', message: `expected object, got ${describeValue(args)}` }] };
  const out = validateObject(params, false, args, '', errors);
  return { ok: errors.length === 0, value: out, errors };
}

/**
 * CLI flags arrive as strings: converts one raw value to what `schema` expects when it is unambiguous, otherwise
 * returns it unchanged so the validator reports `expected integer, got "abc"`.
 * @param {Schema} schema
 * @param {unknown} raw
 * @returns {unknown}
 */
export function coerceCliValue(schema, raw) {
  if (Array.isArray(raw)) return raw.map((item) => coerceCliValue(schema.items ?? { type: 'string' }, item));
  if (typeof raw !== 'string') return raw;
  if ((schema.type === 'integer' || schema.type === 'number') && /^-?\d+(\.\d+)?$/.test(raw.trim())) return Number(raw);
  if (schema.type === 'boolean') {
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  }
  return raw;
}

/**
 * JSON Schema (draft-07 subset) for an object whose properties are a command's `params`, for the later MCP
 * `inputSchema`. CLI-only hints (`positional`) are dropped.
 * @param {Record<string, Schema>} params
 */
export function toJsonSchema(params) {
  const node = (s) => {
    const out = { type: s.type === 'any' ? undefined : s.type };
    if (s.description) out.description = s.description;
    if (s.enum) out.enum = s.enum;
    if (s.default !== undefined) out.default = s.default;
    if (s.min !== undefined) out.minimum = s.min;
    if (s.max !== undefined) out.maximum = s.max;
    if (s.minLength !== undefined) out.minLength = s.minLength;
    if (s.maxLength !== undefined) out.maxLength = s.maxLength;
    if (s.pattern !== undefined) out.pattern = s.pattern;
    if (s.minItems !== undefined) out.minItems = s.minItems;
    if (s.maxItems !== undefined) out.maxItems = s.maxItems;
    if (s.items) out.items = node(s.items);
    if (s.properties) {
      out.properties = Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, node(v)]));
      const req = Object.entries(s.properties).filter(([, v]) => v.required).map(([k]) => k);
      if (req.length > 0) out.required = req;
      out.additionalProperties = s.additionalProperties === true;
    }
    return out;
  };
  return node({ type: 'object', properties: params });
}

/** Flat description of command params for help output. */
export function describeParams(params) {
  return Object.entries(params).map(([name, s]) => ({
    name,
    type: s.type,
    required: s.required === true,
    ...(s.positional !== undefined ? { positional: s.positional } : {}),
    ...(s.default !== undefined ? { default: s.default } : {}),
    ...(s.enum ? { enum: s.enum } : {}),
    ...(s.description ? { description: s.description } : {}),
  }));
}
