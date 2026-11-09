// Extension registry for ShapeSpec types: new shape types (ridge, arc, edgeBand ...) live in their own files and register here, so
// shapeSpec.js is never edited again. shapeSpec.js consults this registry for every type it does not know itself.
//
//   registerShapeType('arc', {
//     props:   { r: size({ required: true }), ... },             // schema language of cli/schema.js + `format` markers (as the built-in TYPES)
//     centred: true,                                              // optional: also takes the `at` | `cx`+`cy` centre (checkCentre)
//     check(spec, path, errors) { ... },                          // optional: cross-field static check (push { path, message })
//     resolve(ctx, spec, rel, resolveShape) { return regions; },  // -> ExPolygon[] of UNROUNDED coordinates; resolveShape resolves nested shapes
//   });
//
// A registered type resolves to a REGION like every built-in type, so polygon.add, colorZone.add, zone.add, boolean, offset,
// selectors' `within` and every other consumer accept it. Registration happens at import time (lib/ops/shapes/index.js imports
// the shape files); a type registered twice, or one that shadows a built-in, is a programming error and throws.

/** @type {Map<string, { props: Record<string, any>, centred?: boolean, check?: Function, resolve: Function }>} */
const EXTRA = new Map();

/**
 * Names of the built-in types of shapeSpec.js, kept here so a registration can be refused (and codes.js can list the types) without importing
 * shapeSpec.js, which would be a cycle. tests/ops/shapeRegistry.test.js pins that this list equals the keys of shapeSpec.js's TYPES.
 */
export const BUILT_IN_SHAPE_TYPES = Object.freeze(['points', 'rect', 'regular', 'ellipse', 'blob', 'roundedRect', 'strip', 'offset', 'boolean', 'ref', 'territory']);
const BUILT_IN = BUILT_IN_SHAPE_TYPES;

/**
 * @param {string} name camelCase type name, e.g. "edgeBand"
 * @param {{ props: Record<string, any>, centred?: boolean, check?: (spec: any, path: string, errors: {path: string, message: string}[]) => void, resolve: (ctx: import('./context.js').OpContext, spec: any, rel: string, resolveShape: Function) => import('../geom/poly.js').ExPolygon[] }} def
 */
export function registerShapeType(name, def) {
  if (typeof name !== 'string' || !/^[a-z][a-zA-Z0-9]*$/.test(name)) throw new Error(`shape type name ${JSON.stringify(name)} must be camelCase letters and digits`);
  if (BUILT_IN.includes(name)) throw new Error(`shape type "${name}" is built in and cannot be registered again`);
  if (EXTRA.has(name)) throw new Error(`shape type "${name}" defined twice`);
  if (!def || typeof def.props !== 'object' || def.props === null) throw new Error(`shape type "${name}": props must be an object`);
  if (typeof def.resolve !== 'function') throw new Error(`shape type "${name}": resolve must be a function`);
  if (def.check !== undefined && typeof def.check !== 'function') throw new Error(`shape type "${name}": check must be a function`);
  EXTRA.set(name, def);
}

/** The registered (non built-in) shape types by name. */
export const extraShapeTypes = () => EXTRA;

/** Every ShapeSpec type name that exists right now: the built-in ones, then the registered ones in registration order. */
export const allShapeTypeNames = () => [...BUILT_IN, ...EXTRA.keys()];
