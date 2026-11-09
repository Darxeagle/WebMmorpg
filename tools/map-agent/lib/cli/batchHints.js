// Op-specific hints for batch-file schema errors (CLI-005). A bad field used to get the same hint for every op ("batch
// format: ..."); the hint now names the op and the field, says what the field accepts (allowed values, shape, range) and
// points at `apply <map> --describe <op>`. Pure: it reads the op declarations it is handed (name -> { param: Schema }),
// so this module knows nothing about the ops themselves.

import { closestName } from '../kernel/suggest.js';
import { UNKNOWN_PROPERTY, REMOVED_PROPERTIES } from './schema.js';

export const GENERIC_BATCH_HINT = 'batch format: {"version":1,"map":"<id>","label":"...","ops":[{"op":"..."}]}';

/** What a `format` marker of a param node means, in words (the markers are the ops track's; unknown ones are skipped). */
const FORMAT_TEXT = Object.freeze({
  point: 'a point: [x, y], {x, y}, an "@name" reference (e.g. "@Spawn", "@Camp A.centroid") or a selector object',
  path: 'an array of points, each one a point (see above)',
  shape: 'a ShapeSpec: an object with a "type" (e.g. {"type":"rect","cx":0,"cy":0,"w":100,"h":50}), an array of points, or an "@name" reference',
  target: 'an "@name", a shape id, a selector object (e.g. {"kind":"zone","name":"Camp A"}) or an array of those',
  smooth: 'true or { "tension": 0..1, "step": 4..1000 }',
  order: '"front", "back", an integer index, {"above": <target>} or {"below": <target>}',
});

const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 3)}...` : text);

/** One line about what a param node accepts. */
function accepts(node) {
  if (node.enum) return `allowed values: ${node.enum.map((v) => JSON.stringify(v)).join(', ')}`;
  if (node.format && FORMAT_TEXT[node.format]) return `expects ${FORMAT_TEXT[node.format]}`;
  const bounds = node.min !== undefined || node.max !== undefined ? ` from ${node.min ?? '-inf'} to ${node.max ?? 'inf'}` : '';
  if (node.type === 'string' && node.pattern) return 'expects a string in the documented format';
  return `expects ${node.type === 'integer' ? 'a whole number' : node.type === 'any' ? 'a value' : `a ${node.type}`}${bounds}`;
}

/**
 * The hint of one schema error.
 * @param {{ path: string, message: string }} error
 * @param {{ ops?: any[], opSchemas?: Record<string, Record<string, any>> }} [context] the raw `ops` array of the batch and the op declarations
 * @returns {string}
 */
export function batchHint(error, { ops = [], opSchemas = {} } = {}) {
  const m = /^ops\[(\d+)\](?:\.(.*))?$/.exec(error.path);
  if (!m) return GENERIC_BATCH_HINT;
  const raw = ops[Number(m[1])];
  const opName = raw && typeof raw === 'object' && typeof raw.op === 'string' ? raw.op : null;
  const rest = m[2] ?? '';
  const known = Object.keys(opSchemas);
  if (rest === 'op' || (rest === '' && opName === null)) {
    const near = opName ? closestName(opName, known, { maxDistance: 3 }) : null;
    return `${near ? `did you mean "${near}"? ` : ''}"apply <map> --catalog" lists every op with its parameters and an example`;
  }
  const schema = opName ? opSchemas[opName] : null;
  if (!schema) return GENERIC_BATCH_HINT;
  const describe = `apply <map> --describe ${opName}`;
  const field = rest.split(/[.[]/)[0];
  if (field === '') return `${opName}: parameters are ${Object.keys(schema).join(', ')}. See: ${describe}`;
  if (error.message.startsWith(UNKNOWN_PROPERTY) && rest === field) {
    if (REMOVED_PROPERTIES[field]) return `${REMOVED_PROPERTIES[field]}. Parameters of ${opName}: ${Object.keys(schema).join(', ')}. See: ${describe}`;
    const near = closestName(field, Object.keys(schema));
    return `"${field}" is not a parameter of ${opName}${near ? `; did you mean "${near}"?` : '.'} Parameters: ${Object.keys(schema).join(', ')}. See: ${describe}`;
  }
  const node = schema[field];
  if (!node) return `${opName}: parameters are ${Object.keys(schema).join(', ')}. See: ${describe}`;
  const what = node.description ? `${clip(node.description, 160)} ` : '';
  return `${opName} "${field}": ${what}${accepts(node)}. See: ${describe}`;
}
