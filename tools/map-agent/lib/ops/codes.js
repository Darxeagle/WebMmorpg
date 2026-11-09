// Diagnostic codes of the ops track (the `apply` command and the op library). Importing this module registers
// them (diagnostics.js refuses an unregistered code). 001-099 are errors (the batch is rolled back), 101-199
// warnings / info (the batch went through). Codes are never reused or renumbered.
//
// RANGES (R2). The catalogue row says whether a code is an error or a warning, NOT its number: an area may use the 1xx range for both.
//   OPS-001..021, 101..119   the core (this file)
//   OPS-022                  camp.place found no position            (codes.shapes.js)
//   OPS-120..139             structures, buildings, settlements      (codes.structures.js)
//   OPS-140..159             water and roads                         (codes.water.js)
//   OPS-160..179             shapes, scatter, paint, camps           (codes.shapes.js)
//   OPS-180..199             the shared plumbing: parts, parent, adopt/detach, lost geometry, decor (this file; OPS-185 and OPS-186 were the ground materials and are retired, never reused)
// An area registers its codes from ITS OWN file with registerOpsCodes() below and nobody else edits that file.

import { registerCodes } from '../kernel/diagnostics.js';
import { VERTEX_LIMIT } from '../kernel/limits.js';
import { allShapeTypeNames } from './shapeRegistry.js';

export const OPS_CODES = Object.freeze({
  // ---- errors ----------------------------------------------------------------------------------------
  E_PARAM: 'OPS-001',
  E_REF: 'OPS-002',
  E_DUP_ALIAS: 'OPS-003',
  E_SELECTOR: 'OPS-004',
  E_EMPTY_TARGET: 'OPS-005',
  E_SHAPE: 'OPS-006',
  E_HOLES: 'OPS-007',
  E_EMPTY_GEOMETRY: 'OPS-008',
  E_NOT_SIMPLE: 'OPS-009',
  E_NAME_TAKEN: 'OPS-010',
  E_SPAWN: 'OPS-011',
  E_HOME: 'OPS-012',
  E_NAME_LOCKED: 'OPS-013',
  E_DERIVED: 'OPS-014',
  E_PROTECTED: 'OPS-015',
  E_OUTSIDE: 'OPS-016',
  E_NO_TERRITORY: 'OPS-017',
  E_ZONE_PIECES: 'OPS-018',
  E_BATCH_TOO_BIG: 'OPS-019',
  E_ID_INTEGRITY: 'OPS-020',
  E_AMBIGUOUS_REF: 'OPS-021',
  // ---- warnings / info ---------------------------------------------------------------------------------
  W_TERRITORY_PARTIAL: 'OPS-101',
  W_TERRITORY_OUTSIDE: 'OPS-102',
  W_ROT_ROUNDED: 'OPS-103',
  W_NO_AS: 'OPS-104',
  I_HOLES_SPLIT: 'OPS-105',
  W_TOO_MANY_VERTICES: 'OPS-106',
  W_EMPTY_SELECTION: 'OPS-107',
  W_CREATED_NOTHING: 'OPS-108',
  I_REPAIRED: 'OPS-109',
  W_MAP_LIMIT: 'OPS-110',
  W_NAME_SHARED: 'OPS-111',
  I_NO_CHANGE: 'OPS-112',
  I_GRID_SNAPPED: 'OPS-113',
  I_CLIPPED: 'OPS-114',
  I_NO_TERRITORY: 'OPS-115',
  I_DRY_RUN: 'OPS-116',
  W_VALIDATION: 'OPS-117',
  W_ORPHANS: 'OPS-118',
  I_PRUNED: 'OPS-119',
  // ---- plumbing (OPS-180..199) ---------------------------------------------------------------------------
  E_PART: 'OPS-180',
  W_GEOMETRY_LOST: 'OPS-181',
  E_PARENT: 'OPS-182',
  E_ADOPT: 'OPS-183',
  W_PARENT_LOST: 'OPS-184',
  // decor (the public registry shared/maps/decor_registry.json, lib/decor/registry.js)
  E_DECOR_TYPE: 'OPS-187',
  E_DECOR_REGISTRY: 'OPS-188',
});

registerCodes({
  'OPS-001': { level: 'error', summary: 'Invalid op parameters (a value the schema cannot express: both at and cx/cy, a non-positive size, an unusable path).' },
  'OPS-002': { level: 'error', summary: 'Unknown reference: an @alias, a persisted tag or a shape id that does not exist (yet).' },
  'OPS-003': { level: 'error', summary: 'The same "as" name is used twice in one batch.' },
  'OPS-004': { level: 'error', summary: 'Invalid selector (unknown key, bad value, bad regular expression).' },
  'OPS-005': { level: 'error', summary: 'The target of an edit op matches no shape.' },
  'OPS-006': { level: 'error', summary: 'Invalid ShapeSpec (unknown type, missing or wrong field).' },
  'OPS-007': { level: 'error', summary: 'The shape has holes where holes are not supported (zones, rects).' },
  'OPS-008': { level: 'error', summary: 'The shape resolved to nothing (offset past the inradius, empty intersection, fully clipped away).' },
  'OPS-009': { level: 'error', summary: 'The polygon is not a simple polygon (crossing edges, zero area, fewer than 3 distinct vertices).' },
  'OPS-010': { level: 'error', summary: 'A zone or point with this name already exists (names are contract names and must be unique).' },
  'OPS-011': { level: 'error', summary: 'Spawn rule violated: exactly one point named Spawn of kind Spawn must exist (use spawn.set).' },
  'OPS-012': { level: 'error', summary: 'Home rule violated: a Home point is named "<Npc> Home" with the NPC name verbatim (use home.set).' },
  'OPS-013': { level: 'error', summary: 'A zone/point name that was present when the batch started would be removed or renamed (needs confirmRename or force).' },
  'OPS-014': { level: 'error', summary: 'Baked obstacles are derived data (compile regenerates them) and cannot be edited by ops.' },
  'OPS-015': { level: 'error', summary: 'shape.set cannot change this field (id, groupId and geometry have their own ops).' },
  'OPS-016': { level: 'error', summary: 'A contract-named zone/point lies outside the territory (or any shape does, with territory policy "error").' },
  'OPS-017': { level: 'error', summary: 'The op needs the territory but the map has no usable territory.json.' },
  'OPS-018': { level: 'error', summary: 'A zone must be one polygon but the shape resolved to several separate pieces.' },
  'OPS-019': { level: 'error', summary: 'The batch is larger than the safety limit (ops or created shapes).' },
  'OPS-020': { level: 'error', summary: 'Id integrity: the batch would give one id to two objects (a shape and a group, or two shapes); it was rolled back.' },
  'OPS-021': { level: 'error', summary: 'Ambiguous reference: an @name matches several zones/points (or a zone and a point) and no alias or feature tag.' },

  'OPS-101': { level: 'warn', summary: 'A shape lies partly outside the territory.' },
  'OPS-102': { level: 'warn', summary: 'A shape lies completely outside the territory (unreachable).' },
  'OPS-103': { level: 'warn', summary: 'Rect/grid rotationDeg is a whole number of degrees; the value was rounded.' },
  'OPS-104': { level: 'warn', summary: 'A creating op has no "as": its objects cannot be replaced by a re-run (re-applying adds them again).' },
  'OPS-105': { level: 'info', summary: 'A shape with holes was split into hole-free pieces (obstacles and colour zones are single rings).' },
  'OPS-106': { level: 'warn', summary: `A shape has more than ${VERTEX_LIMIT} vertices.` },
  'OPS-107': { level: 'warn', summary: 'A selector matched no shape.' },
  'OPS-108': { level: 'warn', summary: 'The op created nothing.' },
  'OPS-109': { level: 'info', summary: 'A polygon was repaired after rounding to whole numbers (it was split or reduced).' },
  'OPS-110': { level: 'warn', summary: 'The map is over a size budget (obstacles or decor).' },
  'OPS-111': { level: 'warn', summary: 'A zone and a point share a name.' },
  'OPS-112': { level: 'info', summary: 'The batch changed nothing (it was already applied).' },
  'OPS-113': { level: 'info', summary: 'A grid size was snapped to a whole number of cells.' },
  'OPS-114': { level: 'info', summary: 'Shapes were clipped to the territory.' },
  'OPS-115': { level: 'info', summary: 'The map has no territory; territory checks were skipped.' },
  'OPS-116': { level: 'info', summary: 'Dry run: the batch was computed, nothing was written.' },
  'OPS-117': { level: 'warn', summary: 'The automatic validation after apply reported problems (apply itself succeeded).' },
  'OPS-118': { level: 'warn', summary: 'Features created earlier by a batch with the same label are no longer produced by it (orphans); "prune": true deletes them.' },
  'OPS-119': { level: 'info', summary: 'Features that the batch no longer produces were pruned ("prune": true).' },

  'OPS-180': { level: 'error', summary: 'A part of a composite op has an invalid label or the same label twice (ctx.part).' },
  'OPS-181': { level: 'warn', summary: 'Outlines lost area or disappeared when they were rounded to whole numbers.' },
  'OPS-182': { level: 'error', summary: 'The "parent" of a feature is not an existing feature (or would make a cycle, or the op has no "as").' },
  'OPS-183': { level: 'error', summary: 'feature.adopt / feature.detach cannot do this (a plain editor group, a child made by its parent op, a cycle).' },
  'OPS-184': { level: 'warn', summary: 'Child features lost their parent (it was deleted or replaced by nothing); they stay on the map as top-level features.' },
  'OPS-187': { level: 'error', summary: 'The "type" of a decor object is not in the decor registry.' },
  'OPS-188': { level: 'error', summary: 'The decor registry (shared/maps/decor_registry.json) is missing or not a valid version 1 file, so a decor type cannot be checked.' },
});

/**
 * Default hint per code, used when the raising site has no more specific advice: every error and warning of the
 * ops track tells the agent what to do next. Other areas add theirs through registerOpsCodes().
 */
export const CODE_HINTS = {
  'OPS-001': 'check the parameter named in the message; "apply <map> --describe <op>" lists the parameters of an op',
  'OPS-002': 'define the name with "as" on an earlier op, or use an exact zone/point name such as "@Spawn" or "@Camp A.centroid", or a selector object such as {"kind":"zone","name":"..."}',
  'OPS-003': 'every "as" must be unique within one batch (it is the alias and the persistent tag)',
  'OPS-004': 'selector keys: kind, ids, name, nameMatch, tag, group, color, has, bbox, near, within, not, limit',
  'OPS-005': 'check the alias or selector; the query command lists what exists',
  get 'OPS-006'() {
    return `ShapeSpec types: ${allShapeTypeNames().join(', ')}`;
  },
  'OPS-007': 'use a shape without holes (polygon.add and colorZone.add split holes for you)',
  'OPS-008': 'check the numbers: an inset may exceed the shape, an intersection may be empty',
  'OPS-009': 'reorder the vertices so the outline does not cross itself, or build it with a boolean shape',
  'OPS-010': 'names are contract names and must be unique; pick another name or edit the existing shape',
  'OPS-011': 'use spawn.set { at } to create or move the single Spawn',
  'OPS-012': 'use home.set { npc, at }: it builds "<Npc> Home" with the NPC name verbatim',
  'OPS-013': 'if the change is intended pass confirmRename: true (force: true for shape.delete) and update the Google Sheet rows and tests that use the name',
  'OPS-014': 'edit the raw obstacles (rect / polygon / grid); compile regenerates the baked ones',
  'OPS-015': 'position: shape.move / shape.rotate; geometry: re-create the shape with its creating op',
  'OPS-016': 'move it inside the territory, enlarge the territory, or set the batch "territory" policy to "warn" or "clip"',
  'OPS-017': 'pin a territory first: territory <map> set <spec>',
  'OPS-018': 'make the shape one connected area, or create one zone per piece',
  'OPS-019': 'split the work into several smaller batches',
  'OPS-020': 'nothing was written: re-run the batch; if it fails again report it (a toolkit bug, or a hand-edited map with clashing ids: run validate <map> and look for schema.id_duplicate)',
  'OPS-021': 'name the one you mean with a selector, e.g. {"kind":"zone","name":"Camp A"} or {"kind":"point","name":"Camp A"}, or give the op an "as" alias and use that',
  'OPS-101': 'move or shrink it, or set the batch "territory" to "clip" (or {"polygon":"clip"}) to cut it at the border; {"<kind>":"ignore"} silences the overhang of that kind',
  'OPS-102': 'move it inside the territory or delete it',
  'OPS-103': 'use whole-degree angles for rects and grids',
  'OPS-104': 'give the op an "as" name, e.g. "as": "camp-a"',
  'OPS-106': 'use fewer points, a smaller "n" or a larger arcTolerance; heavy outlines slow the client and the server navmesh',
  'OPS-107': 'check kind / name / tag; later ops that use this alias will fail',
  'OPS-108': 'check the shape: it may be empty or clipped away by the territory',
  'OPS-110': 'merge or remove small shapes to stay within the budget',
  'OPS-111': 'zones and points are looked up in separate lists, but equal names are confusing',
  'OPS-115': 'pin a territory with: territory <map> set <spec>',
  'OPS-117': 'fix the findings with further ops, or run validate <map> for the full report',
  'OPS-118': 'add "prune": true to the batch header to delete them with the next apply, delete them with shape.delete {"tag": ...}, or add the ops that make them again',
  'OPS-180': 'a part label names a part of the op (ctx.part("walls", ...)): letters, digits, _ and - only, and once per parent in one run',
  'OPS-181': 'the outline was too thin or too spiky to survive whole-number coordinates: make the shape fatter, smooth it, or scale it up',
  'OPS-182': 'parent takes an existing feature: "@tag" of an earlier op or an earlier apply, a zone/point name that belongs to a feature, or a selector; the op also needs an "as"',
  'OPS-183': 'feature.adopt takes shapes and a parent feature; children made by a composite op (tags with "~") belong to it: re-run or delete the parent instead',
  'OPS-184': 're-create the parent (same tag), adopt them under another feature (feature.adopt), or delete them (shape.delete {"tag": ...})',
  'OPS-187': 'list the decor types with: query <map> decor (group, description, base colour, whether it blocks walking and shots)',
  'OPS-188': 'the toolkit reads <shared dir>/decor_registry.json (version 1: groups -> types) or the file in env MAP_AGENT_DECOR; decor cannot be added until the registry is fixed',
};

/**
 * Registers the diagnostic codes of one area (structures, water, shapes ...) from the area's own file: the catalogue rows go to the
 * shared diagnostics catalogue (`help codes:OPS`), the optional `hint` of a row becomes the default hint of the code (CODE_HINTS), so
 * `ctx.fail(code, msg)` carries advice without every call site repeating it. Importing the same table twice is fine; a conflicting
 * redefinition throws.
 * @param {Record<string, { level: 'error'|'warn'|'info', summary: string, hint?: string }>} table keyed by "OPS-NNN"
 */
export function registerOpsCodes(table) {
  const rows = {};
  for (const [code, row] of Object.entries(table)) {
    if (!/^OPS-\d{3}$/.test(code)) throw new Error(`registerOpsCodes: "${code}" is not an OPS-NNN code`);
    rows[code] = { level: row.level, summary: row.summary };
  }
  registerCodes(rows);
  for (const [code, row] of Object.entries(table)) {
    if (typeof row.hint !== 'string') continue;
    if (CODE_HINTS[code] !== undefined && CODE_HINTS[code] !== row.hint) throw new Error(`registerOpsCodes: ${code} already has a different default hint`);
    CODE_HINTS[code] = row.hint;
  }
}
