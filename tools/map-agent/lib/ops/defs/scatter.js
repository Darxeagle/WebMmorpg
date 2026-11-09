// `scatter`: many instances of a template (obstacle rocks, ground-colour blobs, markers, zones) placed with seeded blue-noise spacing and a CLEARANCE
// GUARANTEE: an obstacle instance keeps `gap` (default 75, the minimum corridor) from every obstacle that exists at that point of the batch, from the
// other instances and `edgeMargin` from the territory edge, so a fresh scatter causes no obstacle gap / narrow passage finding by construction.
// OWNER: G1. The placement core is placement/scatterCore.js (pure); the clearance fields placement/avoid.js; the template grammar placement/template.js.
// Documented in ../README.scatter.md.

import { SHAPE_CODES } from '../codes.shapes.js';
import { OBSTACLE_LIMIT, DECOR_LIMIT } from '../../kernel/limits.js';
import { MAX_HEIGHT_CM } from '../../kernel/look.js';
import { obstacleFlagsOf } from '../../doc/shapes.js';
import { makeNoise } from '../../geom/noise.js';
import { boundsOfRegions, unionBounds } from '../../geom/poly.js';
import * as P from '../params.js';
import { avoidParam, buildAvoidSet } from '../placement/avoid.js';
import { checkTemplate, classOf, preparePalette, concretise, atOrigin, TEMPLATE_KINDS } from '../placement/template.js';
import { runScatter, buildDensity, checkDensity } from '../placement/scatterCore.js';
import { createRng } from '../../kernel/rng.js';
import { lookFlagsOf } from '../lookFlags.js';

const TEMPLATE = {
  type: 'object',
  description:
    'What one instance is. kind: "polygon" | "rect" (obstacles), "colorZone" (ground paint), "point", "zone", "decor" (a billboard prop). polygon / colorZone / zone take a "shape" (any ShapeSpec written around the origin; numbers may be [min, max] ranges, "any" is an angle, ryK is a factor on rx); rect takes w, h, rot; point takes pointKind; decor takes type (a decor type id, see query <map> decor), scale (a number or [min, max] within 0.6 .. 1.6) and flip (true | false | "random"), and the footprint of the type is its size for spacing and clearance. Also color (hex, a list, { from, to } or { base, variants, spread }), colorBy (random | noise | cycle), obstacleKind, zoneKind, name (a pattern with {n}), extra, invisible / passable / shootThrough (a decor template takes passable / shootThrough only, as overrides of its type), heightCm (a number or a [min, max] range) and drawnOnly (obstacle templates, parchment look), feather (px, 0..255) and edge (0..1.2) (colorZone templates: the optional watercolour-edge tuning of the ground zone, left out = the client picks it from the colour), and weight (in "templates").',
  properties: {
    kind: { type: 'string', enum: [...TEMPLATE_KINDS], required: true, description: 'polygon | rect | colorZone | point | zone | decor.' },
    type: { type: 'string', minLength: 1, maxLength: 40, description: 'decor templates: the decor type id (required; query <map> decor lists them).' },
    scale: { type: 'any', description: 'decor templates: the scale of every instance, a number or a [min, max] range within 0.6 .. 1.6 (it scales the picture and the footprint).' },
    flip: { type: 'any', description: 'decor templates: true (all mirrored), false, or "random" (each instance a coin flip).' },
    weight: { type: 'number', min: 0.001, max: 1000, description: 'The weighted draw per candidate (templates only; default 1).' },
    shape: { type: 'any', description: 'polygon / colorZone / zone: a ShapeSpec around the origin; numbers may be [min, max] ranges.' },
    w: { type: 'any', description: 'rect: width, a number or a [min, max] range.' },
    h: { type: 'any', description: 'rect: height, a number or a [min, max] range.' },
    rot: { type: 'any', description: 'rect: rotation in degrees (a number, a [min, max] range or "any").' },
    color: { type: 'any', description: '"#hex", a list of them (a palette), { from, to } (a random mix) or { base, variants, spread } (close shades of one colour).' },
    colorBy: { type: 'string', enum: ['random', 'noise', 'cycle'], description: 'How a colour list is used: random per instance, a smooth noise field (neighbours alike), or in turn.' },
    obstacleKind: { type: 'string', maxLength: 60, description: 'The kind label of obstacle instances (e.g. "Rock", "Cliff": the parchment look draws both as masses of their own height).' },
    heightCm: { type: 'any', description: 'Obstacle templates, parchment look: the height of every instance in whole centimetres, 1 to ' + MAX_HEIGHT_CM + ': a number or a [min, max] range (one draw per instance). Leave it out for the default height of the kind.' },
    drawnOnly: P.obstacleLook.drawnOnly,
    pointKind: { type: 'string', maxLength: 60, description: 'point templates: the kind label of the points (required).' },
    zoneKind: { type: 'string', maxLength: 60, description: 'zone templates: the kind label of the zones (default "MobSpawn").' },
    name: { type: 'string', maxLength: 120, description: 'A name pattern with {n} (overrides the op "name").' },
    feather: { ...P.groundEdge.feather, description: 'colorZone templates: ' + P.groundEdge.feather.description },
    edge: { ...P.groundEdge.edge, description: 'colorZone templates: ' + P.groundEdge.edge.description },
    height: { ...P.groundRelief.height, description: 'colorZone templates: ' + P.groundRelief.height.description },
    zoneOrder: { ...P.groundRelief.zoneOrder, description: 'colorZone templates: ' + P.groundRelief.zoneOrder.description },
    extra: P.extra,
    invisible: P.obstacleFlags.invisible,
    passable: P.obstacleFlags.passable,
    shootThrough: P.obstacleFlags.shootThrough,
  },
};

/** The same schema without the per-property descriptions (the items of `templates` repeat `template`: the catalogue should not print it twice). */
const bare = (schema) => ({ ...schema, properties: Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, { ...v, description: undefined }])), description: 'One template, as in `template` (plus its weight).' });
const TEMPLATE_ITEM = bare(TEMPLATE);

/** The height of instance `k` of an obstacle template: its `heightCm` (a number, or one draw from a [min, max] range on a stream of its own, so the placement never moves), else undefined. */
function instanceHeight(ctx, tpl, k) {
  const h = tpl.heightCm;
  if (!Array.isArray(h)) return h;
  return Math.round(ctx.rngFor(`height:${k}`).range(h[0], h[1]));
}

/** The region of the union of the area and the territory: the window the clearance rasters must cover. */
function windowBounds(area, territory) {
  const a = boundsOfRegions(area);
  const t = territory ? territory.bounds : null;
  if (!t) return a;
  return unionBounds(a, t);
}

/** The largest radius of a few sample instances of the templates (the raster window and the hash reach are sized with it). */
function probeRadius(ctx, templates) {
  const rng = createRng(`probe:${ctx.seedKey}`);
  let r = 0;
  for (const t of templates) {
    const hi = (v) => (Array.isArray(v) ? v[1] : v);
    if (t.kind === 'rect') {
      r = Math.max(r, Math.hypot(hi(t.w), hi(t.h)) / 2);
    } else if (t.kind === 'decor') {
      const f = t.decorType.footprint; // the registry entry rides on the template (see run)
      r = Math.max(r, (f.shape === 'rect' ? Math.hypot(f.w, f.h) / 2 : Math.hypot(f.rx, f.ry)) * hi(t.scale ?? 1));
    } else if (t.kind !== 'point') {
      for (let i = 0; i < 5; i++) {
        try {
          for (const ex of ctx.shape(atOrigin(concretise(t.shape, rng)), t.rel)) for (const q of ex.points) r = Math.max(r, Math.hypot(q.x, q.y));
        } catch {
          // a template that cannot be resolved is reported by the run itself
        }
      }
    }
  }
  return r * 1.25 + 10;
}

function topReasons(rejected, n = 4) {
  return Object.entries(rejected)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, n);
}

const REASON_ADVICE = {
  outside: 'enlarge "area"',
  density: 'relax "density": a noise item keeps a candidate with probability (noise - min) / (max - min), so LOWER its "min" (or "max") to accept more candidates; also raise "maxAttempts" if the count stops at attempts',
  spacing: 'the instances fill the area: lower "gap" / "spacing", use smaller templates or reduce "count"',
  edge: 'lower "edgeMargin" or place away from the territory edge',
  exact: 'lower "gap" or the margins',
  shape: 'check the template shape: many candidates produced no usable outline',
};

/** A scatter limited by its density field that still placed this share of "count" is an expected result (OPS-160 as info, not a warning). */
const DENSITY_EXPECTED_SHARE = 0.5;

export const scatterOps = [
  {
    name: 'scatter',
    kind: 'create',
    summary: 'Place many instances of a template (rocks, ground blobs, markers, zones) with seeded spacing and guaranteed clearances from roads, zones, obstacles, points and the territory edge.',
    description:
      'Candidates are drawn at seeded random positions of "area" (default the territory) and kept when they pass the rules; "count" N+1 extends "count" N (the first N instances are the same). An OBSTACLE instance (polygon, rect) keeps "gap" (default 75, the minimum corridor) from every obstacle that exists above this op in the batch, from the other instances and "edgeMargin" (default gap + 15) from the territory edge, so a fresh scatter leaves no sealed gap or narrow passage; a denser look is a grouped template (one massif / ragged shape is one rock group), not a smaller gap. ' +
      'Paint, point and zone instances have no default gap or edge margin. "avoid" lists what else to keep clear of: "roads", "zones", "points", "spawn", "obstacles", "@ref", { "ref" | "select" | "shape" | "class", "margin" }. "density" thins the candidates ({ "noise": { "scale": 600, "seed": 3 } }, { "radial": { "at": P, "r0": 0, "r1": 800 } }, { "inside": { "shape": S, "in": 1, "out": 0.1 } }, or a list of them: the product). ' +
      'The op avoids only what is ABOVE it in the batch: put structures, water, relief and roads before it. The result says how many were placed and which rules rejected most candidates (details.rejected).',
    roles: ['scatter'],
    // read by the gap guard (build/gapGuard.js, 1.8 ms per new shape): an obstacle scatter keeps `gap` (75, the minimum corridor) from every obstacle by construction,
    // there is nothing for the guard to find; with an explicit smaller gap the guard stays on (OPS-161 has warned already, the guard adds where). Not a registry field.
    gapSafe: (p, ctx) => p.gap === undefined || p.gap >= ctx.minCorridor,
    params: {
      area: P.shapeSpec('Where instance CENTRES may lie: any ShapeSpec or "@ref" (default the territory).'),
      count: { type: 'integer', min: 1, max: 3000, description: 'How many instances to place at most. With "fill" it only caps the result.' },
      fill: { type: 'boolean', description: 'true: place until no more fit (a Poisson-disc fill: stops after "patience" failed candidates in a row).' },
      patience: { type: 'integer', min: 20, max: 50000, default: 600, description: 'With fill: how many consecutive failed candidates end the fill.' },
      gap: { type: 'number', min: 0, max: 1000, description: 'Clear distance (edge to edge) between an instance and every existing obstacle and every other instance. Default 75 for obstacle templates (a lower value warns OPS-161); paint, point and zone templates have none unless given (0 = instances must not overlap).' },
      spacing: { type: 'number', min: 0, max: 4000, description: 'Minimum centre-to-centre distance between two instances of this op (default 0).' },
      edgeMargin: { type: 'number', min: 0, max: 2000, description: 'Clear distance to the territory edge. Default gap + 15 for obstacle templates, 0 otherwise.' },
      avoid: avoidParam('What to keep clear of: "roads", "zones", "points", "spawn", "obstacles", "@ref" or { "ref" | "select" | "shape" | "class": ..., "margin": n } (margins: roads 60, zones 60, points 80, spawn 250, anything else = gap).'),
      density: { type: 'any', description: 'A probability field, or a list of them (the product): { "noise": { "scale", "min", "max", "octaves", "seed" } }, { "radial": { "at", "r0", "r1", "invert" } }, { "inside": { "shape", "in", "out" } }.' },
      template: TEMPLATE,
      templates: { type: 'array', minItems: 1, maxItems: 24, items: TEMPLATE_ITEM, description: 'Several templates with "weight": a weighted draw per candidate. All of one class (obstacle | colorZone | point | zone).' },
      name: P.name('A name pattern with {n} (n counts the placed instances from 1), e.g. "Outcrop {n}". Required for point and zone templates.'),
      maxAttempts: { type: 'integer', min: 100, max: 500000, description: 'Budget of candidates (default min(80 x count, 200000); fill 40000).' },
      cell: { type: 'number', min: 4, max: 100, default: 10, description: 'Clearance raster cell in world units (coarser is faster, less exact: the exact test decides anyway).' },
      confirmRename: P.confirmRename('a zone/point name (point and zone templates)'),
      order: P.order,
    },
    check(p, path, errors) {
      const hasList = p.templates !== undefined;
      const list = hasList ? p.templates : p.template !== undefined ? [p.template] : [];
      P.exactlyOne(p, ['template', 'templates'], path, errors);
      list.forEach((t, i) => checkTemplate(t, hasList ? `${path}.templates[${i}]` : `${path}.template`, errors));
      const classes = [...new Set(list.map((t) => classOf(t.kind)))];
      if (classes.length > 1) errors.push({ path: `${path}.templates`, message: `all templates of one scatter must be of one class (obstacle = polygon/rect, colorZone, point, zone, decor), got ${classes.join(' and ')}` });
      if (p.count === undefined && p.fill !== true) errors.push({ path, message: 'give "count" (how many) or "fill": true (as many as fit)' });
      if (p.density !== undefined) checkDensity(p.density, `${path}.density`, errors);
      if (p.name !== undefined && !p.name.includes('{n}')) errors.push({ path: `${path}.name`, message: 'a name pattern must contain {n} so every instance gets its own name' });
      const named = list.filter((t) => t.kind === 'point' || t.kind === 'zone');
      if (named.length > 0 && p.name === undefined && named.some((t) => t.name === undefined)) errors.push({ path, message: 'point and zone instances have contract names: give the op a "name" pattern with {n} (or one on every template)' });
    },
    example: {
      op: 'scatter',
      as: 'boulders',
      count: 5,
      name: 'Boulder {n}',
      template: { kind: 'polygon', obstacleKind: 'Rock', shape: { type: 'blob', rx: [30, 60], ryK: [0.6, 0.9], rot: 'any', roughness: 0.3 }, color: ['#6a6054', '#5f564b'] },
    },
    run(ctx, p) {
      const list = p.templates ?? [p.template];
      const templates = list.map((t, i) => ({ ...t, weight: t.weight ?? 1, palette: preparePalette(t.color), rel: p.templates ? `templates[${i}].shape` : 'template.shape' }));
      const cls = classOf(templates[0].kind);
      // a decor type is checked before the search too (OPS-187), and the registry entry rides on the template: its footprint is the size of every instance
      templates.forEach((t, i) => {
        if (t.kind === 'decor') t.decorType = ctx.resolveDecorType(t.type, p.templates ? `templates[${i}].type` : 'template.type');
      });
      // an instance "solid" for the clearance rules: an obstacle, or decor that stops walking (a haystack keeps the minimum corridor from the walls around it, a bush may stand against them)
      const stopsWalking = (t) => !(typeof t.passable === 'boolean' ? t.passable : t.decorType.passable);
      const obstacle = cls === 'obstacle' || (cls === 'decor' && templates.some(stopsWalking));
      const area = ctx.shape(p.area ?? { type: 'territory' }, 'area');

      const gap = p.gap ?? (obstacle ? ctx.minCorridor : null);
      const edgeMargin = p.edgeMargin ?? (obstacle ? gap + 15 : 0);
      if (obstacle) {
        const low = [];
        if (p.gap !== undefined && p.gap < ctx.minCorridor) low.push(`gap ${p.gap}`);
        if (p.edgeMargin !== undefined && p.edgeMargin < ctx.minCorridor) low.push(`edgeMargin ${p.edgeMargin}`);
        if (low.length > 0) {
          ctx.warn(SHAPE_CODES.W_CLEARANCE_LOW, `${low.join(' and ')} is below the minimum corridor ${ctx.minCorridor}: expect validation findings (obst.sealed_gap, reach.narrow_passage, reach.thin_pocket)`, { rank: ctx.minCorridor - Math.min(p.gap ?? Infinity, p.edgeMargin ?? Infinity) });
        }
      }

      // budgets: the map's obstacle / decor limits and the batch's own
      const visible = ctx.visibleModel();
      const existing = cls === 'decor' ? visible.decor.length : obstacle ? visible.obstacleRects.length + visible.obstaclePolygons.length : cls === 'colorZone' ? visible.colorZones.length : 0;
      const mapLimit = cls === 'decor' ? DECOR_LIMIT : obstacle ? OBSTACLE_LIMIT : Infinity;
      const room = Math.max(0, mapLimit - existing);
      const requested = p.count ?? Infinity;
      const cap = Math.min(requested, room, ctx.createBudget);
      const maxAttempts = p.maxAttempts ?? (p.fill ? 40000 : Math.min(80 * (Number.isFinite(cap) ? cap : 3000), 200000));

      const set = buildAvoidSet(ctx, {
        avoid: p.avoid ?? [],
        bounds: windowBounds(area, ctx.territory),
        cell: p.cell,
        defaultMargin: gap ?? 40,
        obstacleMargin: obstacle ? gap : 40,
        autoObstacles: obstacle ? gap : cls === 'decor' ? 1 : 0, // walk-through decor only stays off the obstacles themselves (1 unit clear), solid things keep the corridor
        edgeMargin,
        reach: probeRadius(ctx, templates),
      });
      const density = buildDensity(ctx, p.density);
      const colorNoise = makeNoise(`color:${ctx.seedKey}`);
      const { instances, stats } = runScatter(ctx, {
        area,
        templates,
        avoid: set,
        density,
        count: cap,
        fill: p.fill === true,
        patience: p.patience,
        maxAttempts,
        gap,
        spacing: p.spacing ?? 0,
        colorNoise: (x, y) => colorNoise.fbm2(2, x / 700, y / 700),
      });

      for (const inst of instances) {
        const tpl = inst.tpl;
        const pattern = tpl.name ?? p.name;
        const name = pattern ? P.applyName(pattern, inst.k + 1) : undefined;
        const extra = { ...(tpl.kind === 'decor' ? {} : { role: 'scatter' }), ...(tpl.extra ?? {}) }; // (decor objects carry no role: the map file keeps the shape of 10_contract.md section 1)
        // one id stream per INSTANCE NUMBER: ids never depend on seeds (re-rolling re-shapes the instances in place) and `count` N+1 extends `count` N with the same ids
        ctx.part(
          `i${inst.k}`,
          () => {
            const flags = tpl.kind === 'polygon' || tpl.kind === 'rect' ? { ...obstacleFlagsOf(tpl), ...lookFlagsOf(ctx, { ...tpl, heightCm: instanceHeight(ctx, tpl, inst.k) }, { kind: tpl.obstacleKind, rel: 'template.' }) } : undefined;
            if (tpl.kind === 'polygon') ctx.emit.polygons(inst.region, { as: 'polygon', name, color: inst.color, kind: tpl.obstacleKind, extra, flags, rel: tpl.rel });
            else if (tpl.kind === 'colorZone') ctx.emit.polygons(inst.region, { as: 'colorZone', name, color: inst.color, feather: tpl.feather, edge: tpl.edge, height: tpl.height, zoneOrder: tpl.zoneOrder, extra, rel: tpl.rel });
            else if (tpl.kind === 'rect') ctx.emit.rect({ cx: inst.x, cy: inst.y, w: inst.rect.w, h: inst.rect.h, rot: inst.rect.rot, name, color: inst.color, kind: tpl.obstacleKind, extra, flags });
            else if (tpl.kind === 'point') ctx.emit.point({ x: inst.x, y: inst.y, name, kind: tpl.pointKind, extra });
            else if (tpl.kind === 'decor') ctx.emit.decor({ type: tpl.type, x: inst.x, y: inst.y, color: inst.color, scale: inst.decor.scale, flip: inst.decor.flip, name, passable: tpl.passable, shootThrough: tpl.shootThrough, typeDefaults: tpl.decorType, extra });
            else ctx.emit.zone(inst.region, { name, kind: tpl.zoneKind ?? 'MobSpawn', color: inst.color, extra, rel: tpl.rel });
          },
          { group: false },
        );
      }

      const top = topReasons(stats.rejected);
      const reasons = top.map(([k, v]) => `${k}:${v}`).join(' ');
      if (p.count !== undefined && stats.placed < Math.min(p.count, cap)) {
        const [first] = top;
        const advice = first ? (REASON_ADVICE[first[0]] ?? `lower the margin of "${first[0]}" or avoid less`) : 'enlarge "area"';
        // a result limited by the density field the agent asked for, with at least half of the instances placed, is an EXPECTED outcome (the field thins the candidates): info.
        // Everything else (the area is full of obstacles, the edge, too few placed) is a real shortfall and stays a warning.
        const expected = first !== undefined && first[0] === 'density' && stats.placed >= DENSITY_EXPECTED_SHARE * p.count;
        ctx.warn(SHAPE_CODES.W_SCATTER_SHORT, `placed ${stats.placed} of ${p.count} in ${stats.attempts} attempts (rejected most: ${reasons || 'none'})`, {
          level: expected ? 'info' : undefined,
          hint: `${advice}; or lower "gap" / the margins, reduce "count"`,
          rank: p.count - stats.placed,
        });
      }
      if (cap < requested && stats.placed >= cap) {
        const budget = cap === room ? `the map's ${cls === 'decor' ? 'decor' : cls === 'obstacle' ? 'obstacle' : 'shape'} budget (${mapLimit}, ${existing} already there)` : `the batch's creation budget (${ctx.createBudget})`;
        ctx.warn(SHAPE_CODES.W_SCATTER_BUDGET, `stopped at ${stats.placed}: ${budget}${Number.isFinite(requested) ? ` while ${requested} were requested` : ''}`, { rank: Number.isFinite(requested) ? requested - cap : 1 });
      }

      return {
        summary: `placed ${stats.placed}${p.count !== undefined ? ` of ${p.count}` : ''} in ${stats.attempts} attempts${reasons ? ` (rejected: ${reasons})` : ''}`,
        details: {
          requested: p.count ?? null,
          placed: stats.placed,
          attempts: stats.attempts,
          stopped: stats.stopped,
          gap,
          spacing: p.spacing ?? 0,
          edgeMargin,
          rejected: stats.rejected,
          byTemplate: stats.byTemplate,
          avoid: set.describe(),
          at: instances.slice(0, 300).map((i) => [i.x, i.y]),
        },
      };
    },
  },
];

