// Which layers a preview draws by default for each view kind, and how a `--layers` list edits that set.
//
// A layer list is a comma separated string (or an array of such strings): a plain name ADDS the layer, a name
// with a "no-", "-" or "!" prefix REMOVES it ("navmesh,heat,no-grid"). The special names "all" and "none" start
// from every layer / from nothing.

import { AgentError } from '../kernel/errors.js';
import { asciiSafe } from '../kernel/diagnostics.js';
import './codes.js';

/**
 * Draw order, bottom to top. (Highlight, diff markers, issue badges and the numbered labels always draw above
 * these when they are asked for.)
 */
export const LAYER_ORDER = Object.freeze([
  'ground', 'unpainted', 'obstacles', 'forest', 'look', 'lookdiff', 'barriers', 'outlines', 'outside', 'navmesh', 'heat', 'grid', 'zones', 'roads', 'decor', 'hierarchy', 'territory', 'points', 'issues', 'scale', 'legend',
]);

/** What each layer shows (also the help text). */
export const LAYER_HELP = Object.freeze({
  ground: 'colorZones and roads in painter order, opaque, as the game clients draw them',
  unpainted: 'magenta hatch where the territory has no ground painted (the client clear colour shows there)',
  obstacles: 'obstacles (walls, cliffs, houses): the raw union as drawn by default (every visible obstacle that is not a forest, whatever its flags); see the obstacles option for the client look. A forest (kind Forest) and a thicket (kind Bushes) are not drawn here: they have their own layer, forest',
  forest: 'vegetation: forests (obstacle polygons of kind Forest) and bushes (kind Bushes), the merged pieces the client file lists as forests and bushes. A forest is a dark floor tint of its colour, an outline and crown discs on a simple grid, and blocks walking and shots; bushes are a light translucent tint, an outline and small discs, and block nothing (walk and shoot through). The discs are an APPROXIMATION that only shows where a polygon has body: the game client draws a forest as one calm wash with a thin outline and a long shadow, and bushes as their ground patch (a calm tint, no line, no shadow)',
  look: 'the schematic parchment look: the drawn masses (Building, Wall, Fence, Rock, Cliff; not invisible, not vegetation) in height order, taller on top, each with a soft shadow falling south-east (+x, +y; 0.05 x heightCm world units), the authored colour (the client tone of its kind when none) and an ink edge; Holes cut out of every mass taller than their floor level, dashed, with their floor colour; labels h450 (height in cm) and d-100 (depth in cm) when few objects are in view or with --labels names. Replaces the raw obstacles layer in the default sets of a map with a look (--look auto) or with --look schematic / parchment; --obstacles client keeps the player look',
  lookdiff: 'hatches (pink) where the drawn masses (Building, Wall, Fence; minus their holes) and the collision of the same kinds (everything that stops walking, invisible included) differ: a drawn wall nothing blocks, or a blocking wall nobody sees. Strips narrower than 24 units are ignored. Off by default',
  barriers: 'invisible obstacles (no client draws them; they stop walking, and shots too unless shoot-through) as a thin dashed outline with no fill, so the ground under them stays readable; visible shoot-through obstacles (shots pass) with long dashes; passable obstacles (walk through) with dots. On in the design look, off with --obstacles client (the player look)',
  outlines: 'every raw obstacle rect/polygon outlined, grid footprints dashed',
  outside: 'dims everything outside the territory and marks shapes that lie outside it',
  navmesh: 'the walkable area (territory inset by the padding minus obstacles) in green',
  heat: 'travel distance from Spawn (or --heat-from) over the walkable area; unreachable walkable ground in magenta',
  grid: 'coordinate grid lines with the numbers in a margin',
  zones: 'gameplay zones: tint + outline, colour by kind',
  roads: 'road centre lines (dashed)',
  decor: 'decor props: the footprint outline (orange = stops walking and shots, yellow dashes = stops walking, shots pass, mint dashes = walk through, red = type not in the registry), a dot in the colour of the prop, its type as a label when there is room',
  hierarchy: 'the feature tree: every feature outlined with a dashed line round the union of its shapes and those of its descendants; the deeper in the tree, the denser the dashes (a place long dashes, an element dots), one colour per top-level feature, names on the first levels (off by default)',
  territory: 'the territory outline (dashed white)',
  points: 'points (Spawn white, NPC homes cyan, others by kind) with numbered or named labels',
  issues: 'validation findings with a position, as numbered badges (needs the validate command)',
  scale: 'scale bar',
  legend: 'colour legend (also in the sidecar)',
});

export const LAYER_NAMES = Object.freeze([...LAYER_ORDER]);

const BASE = ['ground', 'unpainted', 'obstacles', 'forest', 'barriers', 'outside', 'zones', 'decor', 'territory', 'grid', 'points', 'scale', 'legend'];

/** Default layer set per view kind. */
export const PRESETS = Object.freeze({
  overview: Object.freeze([...BASE]),
  detail: Object.freeze([...BASE, 'roads']),
  sheet: Object.freeze(BASE.filter((l) => l !== 'legend')),
});

/** Default long image edge in pixels per view kind (overview ~1400, detail ~1100, contact sheet <= 2000). */
export const DEFAULT_SIZES = Object.freeze({ overview: 1400, detail: 1100, sheet: 2000 });

/**
 * Applies a `--layers` edit list to the default set of a view kind.
 * @param {'overview'|'detail'|'sheet'} view
 * @param {string|string[]|undefined} spec
 * @param {{ obstacles?: 'raw'|'client'|'both', look?: boolean }} [opts] look: the schematic parchment look is wanted (always true in the preview command: the client has one look, and a map without a `look` is parchment): the default set then shows `look` instead of the raw `obstacles` layer (not with `obstacles: 'client'` or `'both'`, which ask for the saved bake); obstacles: 'client' is the player look: the default set then has no `barriers` layer (invisible obstacles are not drawn), `--layers barriers` still adds it
 * @returns {Set<string>} the final layer names
 * @throws {AgentError} PRV-002 for an unknown layer name
 */
export function resolveLayers(view, spec, { obstacles, look } = {}) {
  const out = new Set(PRESETS[view] ?? PRESETS.overview);
  if (look && (obstacles === undefined || obstacles === 'raw')) {
    out.delete('obstacles');
    out.add('look');
  }
  if (obstacles === 'client') out.delete('barriers');
  const items = (Array.isArray(spec) ? spec : spec === undefined ? [] : [spec])
    .flatMap((s) => String(s).split(','))
    .map((s) => s.trim())
    .filter(Boolean);
  for (const item of items) {
    const lower = item.toLowerCase();
    if (lower === 'all') {
      for (const l of LAYER_NAMES) out.add(l);
      continue;
    }
    if (lower === 'none') {
      out.clear();
      continue;
    }
    const m = /^(no-|-|!)(.+)$/.exec(lower);
    const name = m ? m[2] : lower;
    if (!LAYER_NAMES.includes(name)) {
      throw new AgentError('PRV-002', `unknown layer ${asciiSafe(JSON.stringify(item))}`, { where: { kind: 'param', name: 'layers' }, hint: `layers: ${LAYER_NAMES.join(', ')} (prefix with no- to remove one; all / none reset the set)` });
    }
    if (m) out.delete(name);
    else out.add(name);
  }
  return out;
}

/** The values of the `look` option / the `--look` flag. */
export const LOOK_MODES = Object.freeze(['auto', 'schematic', 'parchment']);

