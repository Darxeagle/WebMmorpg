// camp.place (round 2): N named monster camps with distinct outlines, found by a deterministic search under measurable rules, that NEVER MOVE after
// they were created. The search lives in lib/ops/placement/campSearch.js, the outline recipes in campFamilies.js, the dressing (ground paint around and
// inside each camp) reuses the gradient code of paint.rings (placement/gradient.js). Documented in README.camps.md.
//
// A camp is ONE zone (a named, contract-named polygon) plus optional ground paint, each camp being a child feature of the op's feature:
//   <as>                       the feature (a container: the camps are its parts)
//   <as>~<slug>                one camp: its zone (role "camp")
//   <as>~<slug>~halo           the gradient around the outline (role "halo")
//   <as>~<slug>~clearing       the gradient inside the outline (role "patch")
// so moving / rotating / deleting the parent moves every camp with its paint, and "@<zone name>.centroid" points at the camp itself.
// No obstacle ever goes inside a camp: monsters spawn at random points of the zone and the boss stands at its centre.

import { toRegion } from '../../geom/poly.js';
import { offsetRegions } from '../../geom/clip.js';
import { MIN_ZONE_AREA } from '../../kernel/limits.js';
import { OPS_CODES } from '../codes.js';
import { CAMP_CODES as C } from '../codes.camps.js';
import { avoidParam } from '../placement/avoid.js';
import { FAMILIES, FAMILY_NOTES } from '../placement/campFamilies.js';
import { planCamps, MAX_CAMPS } from '../placement/campSearch.js';
import { GRADIENT_PROPS, checkGradient, buildGradient, emitGradient, clipToTerritory } from '../placement/gradient.js';
import * as P from '../params.js';

const { palette, steps, maxDeltaE, ragged } = GRADIENT_PROPS;

const HALO = {
  type: 'object',
  properties: {
    palette,
    width: { type: 'number', min: 24, max: 600, default: 90, description: 'How far the halo reaches outside the outline, in world units (default 90).' },
    steps,
    maxDeltaE,
    ragged,
    name: P.name('Name of the halo colour zones; {n} is the band number from 1.'),
  },
  description: 'Ground gradient AROUND each camp, from the surrounding ground colour (palette[0], at the outer edge) towards the camp ground (the last colour, at the outline).',
};

const CLEARING = {
  type: 'object',
  properties: {
    palette,
    depth: { type: 'number', min: 24, max: 1000, description: 'Width of the gradient inside the outline, in world units (default 35% of the camp\'s across).' },
    steps,
    maxDeltaE,
    ragged,
    name: P.name('Name of the clearing colour zones; {n} is the band number from 1.'),
  },
  description: 'Ground gradient INSIDE each camp, from the outline (palette[0]) to the centre (the last colour).',
};

/** The ground paint around and inside one camp (child parts of the camp). Returns how many colour zones it made. */
function dressCamp(ctx, camp, paint, extra, report) {
  let zones = 0;
  const base = [toRegion(camp.ring)];
  const note = (what, why) => ctx.warn(C.W_CAMP_PAINT, `camp "${camp.name}": the ${what} could not be built (${why})`, { where: { kind: 'zone', name: camp.name } });
  if (paint.halo) {
    ctx.part('halo', () => {
      const g = paint.halo;
      const width = g.width ?? 90;
      const region = clipToTerritory(ctx, offsetRegions(base, width, { join: 'round' })).region;
      if (region.length === 0) return note('halo', 'it lies outside the territory');
      const built = buildGradient(ctx, region, { palette: g.palette, steps: g.steps, depth: width, maxDeltaE: g.maxDeltaE, ragged: g.ragged }, { mode: 'fill', rel: 'paint.halo', noiseKey: `${camp.slug}:halo` });
      const made = emitGradient(ctx, built, { name: g.name, role: 'halo', rel: 'paint.halo', extra });
      zones += made.zones;
      report.halo = { bands: built.bands.length, colorZones: made.zones, maxStepDeltaE: Math.round(built.plan.maxStep * 10) / 10 };
      if (built.bands.length === 0) note('halo', 'no band fits');
    });
  }
  if (paint.clearing) {
    ctx.part('clearing', () => {
      const g = paint.clearing;
      const depth = Math.max(24, g.depth ?? Math.round(camp.breadth * 0.3));
      const built = buildGradient(ctx, base, { palette: g.palette, steps: g.steps, depth, maxDeltaE: g.maxDeltaE, ragged: g.ragged }, { mode: 'fill', rel: 'paint.clearing', noiseKey: `${camp.slug}:clearing` });
      const made = emitGradient(ctx, built, { name: g.name, role: 'patch', rel: 'paint.clearing', extra });
      zones += made.zones;
      report.clearing = { bands: built.bands.length, colorZones: made.zones, depth: Math.round(built.depth), maxStepDeltaE: Math.round(built.plan.maxStep * 10) / 10 };
      if (built.bands.length === 0) note('clearing', 'no band fits');
    });
  }
  return zones;
}

export const campOps = [
  {
    name: 'camp.place',
    kind: 'create',
    summary: 'Place N named monster camps (zones) with different outlines, under measurable rules, by a deterministic search; an existing camp never moves.',
    description:
      'Each camp is one named zone 300 to 450 across (size) with an outline chosen from six families (oval, square, peanut, bean, long, jagged; each a ShapeSpec recipe, see README.camps.md) so that no two camps look alike: ' +
      'the silhouette distance between every pair is at least variety.minDistance (0.12) and the tool prefers a family not used yet. The search is deterministic (seed) and a candidate is accepted only when: the centre lies in "within" (and in the sector of its "dir"), the outline keeps every "avoid" margin and edgeMargin, ' +
      'the centre to centre distance to every other camp (also existing zones of the same kind) is at least spacing, the area is at least 40,000, the centroid lies on free walkable ground inside the outline, obstacles cover at most maxCover of it, ' +
      'the free fighting room is found (query free, the validator\'s own measure: room) and Spawn can reach it. Camps contain NO obstacles. ' +
      'CAMPS NEVER MOVE: a camp whose name is already there from an earlier apply stays exactly where it is (a warning OPS-175 says when it now breaks a rule); a camp changes only by hand (shape.move, shape.set), by "at" (pin one camp), or by "reroll" (re-place these camps). ' +
      'Names are contract names (confirmRename to drop one). "paint" dresses each camp with ground gradients (halo outside, clearing inside) as child features. ' +
      'Batch order: world first (walls, water, relief), then spawn.set and points, then camp.place, then roads to the camps, then scatter, then paint. Result: details.camps (family, across, area, cover, free, centroid, attempts, rejections) and details.pairs.',
    roles: ['camp', 'halo', 'patch'],
    orderKinds: ['colorZone'],
    params: {
      camps: { type: 'array', minItems: 1, maxItems: MAX_CAMPS, required: true, items: { type: 'any', format: 'campEntry' }, description: `The camps, 1 to ${MAX_CAMPS}: a name (verbatim, a contract name) or { name, dir, around, spread, minRadius, maxRadius, within, at, size, family }. "dir" (a compass word N..NW or degrees, clockwise on screen, 0 = east) with "around" (default the territory centre), "spread" (half-width in degrees, default 40) and "minRadius" confine the centre to a sector; "within" is a ShapeSpec; "at" pins this camp's centre; "size" and "family" override the op's.` },
      size: { type: 'array', items: { type: 'number', min: 120, max: 2000 }, minItems: 2, maxItems: 2, default: [300, 450], description: '"Across" (the longest vertex-to-vertex distance) of a camp is drawn from [min, max] and the outline is scaled EXACTLY to it.' },
      spacing: { type: 'number', min: 0, max: 20000, default: 600, description: 'Minimum CENTRE TO CENTRE distance between two camps (also to existing zones of the same kind). With camps up to 450 across the edges are then at least 150 apart.' },
      gap: { type: 'number', min: 0, max: 5000, default: 0, description: 'Optional extra EDGE TO EDGE distance between two camps (outline to outline); 0 = no extra rule.' },
      within: P.shapeSpec('Where camp centres may lie (ShapeSpec, default the whole territory); per camp "within" intersects with it.'),
      avoid: avoidParam('What the outline must keep clear of: "roads", "zones", "points", "obstacles", "@ref", or { ref | select | shape | class, margin }: e.g. { "ref": "@hamlet-walls", "margin": 400 }, { "select": { "kind": "point" }, "margin": 500 } (Spawn included), { "ref": "@river", "margin": 150 }. A margin is the clear edge-to-edge distance (default 150 for ref / select / shape items).'),
      edgeMargin: { type: 'number', min: 0, max: 3000, default: 150, description: 'Clear distance from the outline to the territory edge.' },
      maxCover: { type: 'number', min: 0, max: 1, default: 0.15, description: 'The most of a camp\'s area that obstacles may cover (0.15 = 15%).' },
      room: {
        type: 'object',
        properties: {
          radius: { type: 'number', min: 1, max: 200, default: 40, description: 'Clearance of one monster slot (world units).' },
          count: { type: 'integer', min: 1, max: 40, default: 8, description: 'How many slots must fit.' },
          spacing: { type: 'number', min: 1, max: 400, default: 90, description: 'Minimum distance between two slots.' },
        },
        default: { radius: 40, count: 8, spacing: 90 },
        description: 'Free fighting room inside each camp, measured with query free (the validator\'s zone.free_room definition), reachable from Spawn.',
      },
      variety: {
        type: 'object',
        properties: { minDistance: { type: 'number', min: 0, max: 1, default: 0.12, description: 'Smallest silhouette distance between any two camps (0 = no rule; two near-identical ovals are about 0.04, different families 0.1 to 0.3).' } },
        default: { minDistance: 0.12 },
        description: 'The measured variety rule: no two camps may look alike.',
      },
      families: { type: 'array', items: { type: 'string', enum: [...FAMILIES] }, minItems: 1, description: `Restrict the outline families (default all: ${FAMILIES.map((f) => `${f} = ${FAMILY_NOTES[f]}`).join('; ')}).` },
      kind: { type: 'string', default: 'MobSpawn', description: 'The zone kind (free text, no server behaviour); existing zones of this kind count as camps for spacing and variety.' },
      color: P.color('Optional display colour of the zones.'),
      candidates: { type: 'integer', min: 1, max: 64, default: 6, description: 'Feasible candidates collected per camp; the one farthest from the other camps wins.' },
      maxAttempts: { type: 'integer', min: 50, max: 20000, default: 800, description: 'Attempts per camp before OPS-022 (a pinned camp tries at most 300).' },
      reroll: { type: 'any', description: 'true = place every camp again; a list of camp names = place only those again (a camp is otherwise kept exactly where an earlier apply put it).' },
      paint: {
        type: 'object',
        properties: { halo: HALO, clearing: CLEARING },
        description: 'Ground paint around (halo) and inside (clearing) each camp, as child features <as>~<camp>~halo / ~clearing. Palettes are in painter order; both are optional.',
      },
      confirmRename: P.confirmRename('a camp name'),
      extra: P.extra,
      order: P.order,
    },
    check(p, path, errors) {
      if (p.size[0] > p.size[1]) errors.push({ path: `${path}.size`, message: 'expected [min, max] with min <= max' });
      if (p.reroll !== undefined && p.reroll !== true && p.reroll !== false && !(Array.isArray(p.reroll) && p.reroll.every((n) => typeof n === 'string'))) errors.push({ path: `${path}.reroll`, message: 'expected true or a list of camp names' });
      if (p.families && new Set(p.families).size !== p.families.length) errors.push({ path: `${path}.families`, message: 'a family is listed twice' });
      const names = p.camps.map((c) => (typeof c === 'string' ? c : c?.name));
      names.forEach((n, i) => {
        if (typeof n === 'string' && names.indexOf(n) !== i) errors.push({ path: `${path}.camps[${i}]`, message: `the name "${n}" is used twice (zone names are unique)` });
      });
      if (p.paint?.halo) checkGradient({ ...p.paint.halo, depth: undefined }, `${path}.paint.halo`, errors);
      if (p.paint?.clearing) checkGradient(p.paint.clearing, `${path}.paint.clearing`, errors);
    },
    example: { op: 'camp.place', as: 'camps', camps: ['Camp A', 'Camp B'], size: [300, 450], spacing: 600 },
    run(ctx, p) {
      // camps are found again by the tag of this feature on the next apply (that is how they stay where they are): without "as" they would be placed anew and clash by name
      if (ctx.as === undefined) ctx.fail(OPS_CODES.E_PARAM, 'camp.place needs an "as": the camps are kept where they are by the tag of this feature', { hint: 'add "as": "camps" (the camps then stay put on every re-apply of the batch)' });
      const plan = planCamps(ctx, p);
      for (const w of plan.warnings) {
        ctx.warn(C.W_CAMP_BROKEN, `camp "${w.name}" was kept where it is but now breaks: ${w.broken.join('; ')}`, { where: { kind: 'zone', name: w.name }, rank: w.broken.length });
      }
      const report = [];
      let paintZones = 0;
      plan.camps.forEach((camp, i) => {
        const row = {};
        ctx.part(camp.slug, () => {
          const zone = ctx.emit.zone([toRegion(camp.ring)], { name: camp.name, kind: p.kind, color: p.color, extra: { ...p.extra, role: 'camp', family: camp.family }, rel: `camps[${i}]` });
          if (!zone) ctx.fail(OPS_CODES.E_OUTSIDE, `camp "${camp.name}" lies completely outside the territory (territory policy "clip")`, { where: { kind: 'zone', name: camp.name } });
          row.zone = zone.id;
          if (p.paint) paintZones += dressCamp(ctx, camp, p.paint, p.extra, row);
        });
        report.push({
          name: camp.name,
          slug: camp.slug,
          zone: row.zone,
          family: camp.family,
          at: [Math.round(camp.centroid.x), Math.round(camp.centroid.y)],
          across: Math.round(camp.across),
          area: Math.round(camp.area),
          compactness: Math.round(camp.compactness * 100) / 100,
          cover: Math.round(camp.cover * 1000) / 1000,
          free: camp.free,
          kept: camp.kept === true,
          pinned: camp.pinned === true,
          attempts: camp.stats.attempts,
          rejected: camp.stats.rejected,
          ...(camp.broken && camp.broken.length > 0 ? { broken: camp.broken } : {}),
          ...(row.halo ? { halo: row.halo } : {}),
          ...(row.clearing ? { clearing: row.clearing } : {}),
        });
      });
      const kept = plan.camps.filter((c) => c.kept).length;
      const list = report.map((r) => `${r.name} [${r.family} ${r.across} across at ${r.at[0]},${r.at[1]}${r.kept ? ' kept' : ''}]`).join('; ');
      return {
        summary: `${plan.camps.length} camp(s): ${kept} kept, ${plan.camps.length - kept} placed: ${list}`,
        details: {
          camps: report,
          pairs: plan.pairs,
          kept,
          placed: plan.camps.length - kept,
          rules: { size: p.size, spacing: p.spacing, gap: p.gap, edgeMargin: p.edgeMargin, maxCover: p.maxCover, room: p.room, minArea: MIN_ZONE_AREA, variety: p.variety.minDistance },
          avoid: plan.world.avoid.describe(),
          paint: { colorZonesCreated: paintZones, colorZonesOnMap: ctx.visibleModel().colorZones.length },
        },
      };
    },
  },
];

