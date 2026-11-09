// The op registry and its machine-readable catalogue.
//
// An op definition is plain data plus a synchronous `run`:
//
//   {
//     name: 'rect.add',                    // 'noun.verb' (or a bare 'select' / 'note')
//     kind: 'create' | 'set' | 'edit' | 'select' | 'meta',
//        create : makes shapes; with `as` they form a FEATURE that a re-run replaces in place (replace-by-tag)
//        set    : create-or-update a contract-named point (spawn.set, home.set); `as` is only an alias
//        edit   : changes existing shapes (target + fields); `as` names the affected shapes for later ops
//        select : names a set of shapes (alias only);  meta : no map change (note)
//     summary, description?,
//     params: { name: Schema },            // schema language of cli/schema.js + `format` markers (formats.js);
//                                          // `as` and `seed` are added to every op (COMMON_PARAMS)
//     check?(params, path, errors),        // static cross-field validation (path-qualified errors)
//     example: { op: 'rect.add', ... },    // a complete, valid op: documentation, tests and `apply --describe` use it
//     roles?: ['wall', 'gate'],            // the `role` words the op stamps on its shapes (ROLE_WORDS in roles.js): catalogue only, "@alias.gates" works for them
//     orderKinds?: ['polygon'],            // creating ops: the shape kinds the `order` param applies to (default: all). A composite whose
//                                          // pieces live in several arrays declares the one array `order: {above: ...}` can sensibly address
//     run(ctx, params) -> void | { targets?: string[], summary?: string, details?: object, note?: string }
//        summary  appended to the op's summary line; details  JSON data returned as ops[i].details (resolved gaps, placed buildings ...)
//   }
//
// Every CREATING op also accepts `parent` (a feature to hang the new feature under, see feature.js): it is added here, so no op declares it.
//
// listOps() is the data the CLI help, the docs and the later MCP tool descriptions derive from.

import { toJsonSchema } from '../cli/schema.js';
import { KIND_TO_ARRAY } from '../bridge/editorBridge.js';
import { AS_PATTERN } from './refs.js';
import { checkFormats } from './formats.js';
import { ROLE_WORDS } from './roles.js';
import { order as ORDER_PARAM } from './params.js';

export const OP_KINDS = Object.freeze(['create', 'set', 'edit', 'select', 'meta']);

/** Params that every CREATING op gets next to its own (registry.js adds them; an op that declares one of these names is refused). */
export const CREATE_PARAMS = Object.freeze({
  parent: {
    type: 'any',
    format: 'target',
    description: 'Hang the feature this op makes under an existing feature (needs "as"): "@tag" of an earlier op or apply, a zone/point name that belongs to a feature, or a selector. Moving, rotating or deleting the parent then acts on this feature too (its subtree); re-running this op keeps it attached.',
  },
});

export const COMMON_PARAMS = Object.freeze({
  as: {
    type: 'string',
    pattern: AS_PATTERN,
    description: 'Name of what this op makes or affects. Later ops refer to it as "@name" (also "@name.centroid" / ".bounds" / ".outline"). On a creating op it is also the persistent tag: re-applying the batch REPLACES the objects tagged with the same name, in place (same ids, same array slots).',
  },
  seed: { type: 'integer', description: 'Re-rolls the random parts of THIS op only (blob outlines); the batch seed is the default.' },
});

/** @type {Map<string, any>} */
const OPS = new Map();

/** @param {any[]} defs */
export function defineOps(defs) {
  for (const def of defs) {
    const where = `op ${JSON.stringify(def?.name)}`;
    if (!def || typeof def.name !== 'string' || !/^[a-z][a-zA-Z]*(\.[a-zA-Z]+)?$/.test(def.name)) throw new Error(`${where}: name must look like "noun.verb"`);
    if (!OP_KINDS.includes(def.kind)) throw new Error(`${where}: kind must be one of ${OP_KINDS.join(', ')}`);
    if (typeof def.summary !== 'string' || def.summary === '') throw new Error(`${where}: summary is required`);
    if (!def.params || typeof def.params !== 'object') throw new Error(`${where}: params must be an object`);
    for (const reserved of ['op', ...Object.keys(COMMON_PARAMS)]) if (reserved in def.params) throw new Error(`${where}: param "${reserved}" is reserved`);
    if (typeof def.run !== 'function') throw new Error(`${where}: run must be a function`);
    if (!def.example || def.example.op !== def.name) throw new Error(`${where}: example must be a complete op with op: ${JSON.stringify(def.name)}`);
    if (OPS.has(def.name)) throw new Error(`${where}: defined twice`);
    if (def.roles !== undefined && !(Array.isArray(def.roles) && def.roles.every((r) => ROLE_WORDS.includes(r)))) throw new Error(`${where}: roles must be a list of role words (${ROLE_WORDS.join(', ')})`);
    if (def.orderKinds !== undefined) {
      if (def.kind !== 'create') throw new Error(`${where}: orderKinds only applies to creating ops`);
      if (!(Array.isArray(def.orderKinds) && def.orderKinds.length > 0 && def.orderKinds.every((k) => k in KIND_TO_ARRAY))) throw new Error(`${where}: orderKinds must be a non-empty list of shape kinds (${Object.keys(KIND_TO_ARRAY).join(', ')})`);
    }
    if (def.kind === 'create') {
      for (const reserved of Object.keys(CREATE_PARAMS)) if (reserved in def.params) throw new Error(`${where}: param "${reserved}" is reserved for creating ops`);
      // `order` (painter order at creation) is a param of every creating op: the ones that declare it themselves keep their declaration
      OPS.set(def.name, { ...def, params: { ...def.params, ...('order' in def.params ? {} : { order: ORDER_PARAM }), ...CREATE_PARAMS } });
    } else OPS.set(def.name, def);
  }
}

/** @returns {any|undefined} */
export function getOp(name) {
  return OPS.get(name);
}

/** Op names in registration order. */
export function opNames() {
  return [...OPS.keys()];
}

/** The `opSchemas` argument of cli/batch.js validateBatch: { opName: { as, seed, ...params } } (the `op` field is implied). */
export function opSchemas() {
  return Object.fromEntries([...OPS.values()].map((def) => [def.name, { ...COMMON_PARAMS, ...def.params }]));
}

/** Object schema of one whole op record (including `op`). */
export function opObjectSchema(name) {
  const def = OPS.get(name);
  return { type: 'object', properties: { op: { type: 'string', required: true, enum: [name] }, ...COMMON_PARAMS, ...def.params } };
}

/**
 * Static check of an op's params (after schema validation + defaults): format checkers (points, paths, shapes,
 * targets) and the op's own cross-field `check`.
 * @param {any} def
 * @param {Record<string, unknown>} params
 * @param {string} path e.g. "ops[3]"
 * @returns {{ path: string, message: string }[]}
 */
export function checkOpParams(def, params, path) {
  const errors = [];
  checkFormats(def.params, params, path, errors);
  if (errors.length === 0 && def.check) def.check(params, path, errors);
  return errors;
}

function describeOpParams(def) {
  return Object.entries({ ...COMMON_PARAMS, ...def.params }).map(([name, s]) => ({
    name,
    type: s.type === 'any' && s.format ? s.format : s.type,
    required: s.required === true || s.checkedRequired === true,
    ...(s.default !== undefined ? { default: s.default } : {}),
    ...(s.enum ? { enum: s.enum } : {}),
    ...(s.min !== undefined ? { min: s.min } : {}),
    ...(s.max !== undefined ? { max: s.max } : {}),
    ...(s.format ? { accepts: s.format } : {}),
    ...(s.description ? { description: s.description } : {}),
  }));
}

/**
 * The op catalogue as plain data.
 * @param {{ name?: string }} [opts] restrict to one op
 * @returns {{ name: string, kind: string, tagged: boolean, summary: string, description?: string, params: object[], jsonSchema: object, example: object }[]}
 */
export function listOps({ name } = {}) {
  return [...OPS.values()]
    .filter((def) => name === undefined || def.name === name)
    .map((def) => ({
      name: def.name,
      kind: def.kind,
      tagged: def.kind === 'create',
      summary: def.summary,
      ...(def.description ? { description: def.description } : {}),
      ...(def.roles ? { roles: [...def.roles] } : {}),
      ...(def.orderKinds ? { orderKinds: [...def.orderKinds] } : {}),
      params: describeOpParams(def),
      jsonSchema: toJsonSchema({ op: { type: 'string', required: true, enum: [def.name] }, ...COMMON_PARAMS, ...def.params }),
      example: def.example,
    }));
}
