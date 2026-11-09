// `decor.add`: billboard props (bushes, haystacks, signs, woodpiles ...) placed exactly: one, a list, or a line along a path. Random scatters over an
// area are `scatter` with a "decor" template (placement/template.js); this op is for the places the designer decides.
//
// A decor object is a point with a TYPE of the public registry (shared/maps/decor_registry.json, lib/decor/registry.js, listed by `query <map> decor`).
// The type owns the look, the footprint (what it blocks) and the default flags passable (walk through it) and shootThrough (shots and sight pass); the
// object may carry its own colour (the intended colour: the game tints the picture towards it), scale (0.6 .. 1.6, scales picture AND footprint) and flip
// (mirrored), and explicit passable / shootThrough overrides (stored only when they differ from the type's default).
//
// Documented in ../README.decor.md.

import { DECOR_LIMIT } from '../../kernel/limits.js';
import { makeNoise } from '../../geom/noise.js';
import { cumulative, pointAt } from '../../geom/path.js';
import { OPS_CODES } from '../codes.js';
import * as P from '../params.js';
import { checkColor, checkDecorScale, checkDecorFlip, preparePalette, pickColor, rollDecorLook } from '../placement/template.js';
import { DECOR_SCALE_MIN, DECOR_SCALE_MAX } from '../../decor/registry.js';

/** `along` spacing bounds: tighter than this is a wall of sprites, not a line. */
const SPACING_MIN = 4;
const MAX_POINTS = 3000;

/** The positions of an `along` request: every `spacing` units of arc length from `start`, the last one at most `end` units before the end of the path. */
function alongPositions(path, { spacing, start = 0, end = 0, closed = false }) {
  const info = cumulative(path, closed);
  const out = [];
  const limit = closed ? info.total - 1e-6 : info.total - end + 1e-6;
  for (let s = start; s <= limit && out.length <= MAX_POINTS; s += spacing) {
    const q = pointAt(path, closed, s, info);
    out.push({ x: q.x, y: q.y, tx: q.tx, ty: q.ty });
  }
  return out;
}

export const decorOps = [
  {
    name: 'decor.add',
    kind: 'create',
    summary: 'Add decor props (a bush, a haystack, a sign, a woodpile ...): one at a point, a list of points, or a line of them along a path.',
    description:
      'The "type" is an id of the decor registry (query <map> decor lists the types with their description, base colour and what they block). Give exactly one place form: "at" (one), "points" (a list) or "along" ({ path, spacing } = one every "spacing" units of arc length from the start of the path, optionally "start" / "end" margins, a sideways "jitter" and a closed ring). ' +
      'The type decides whether the prop blocks walking (passable) and shots (shootThrough) and how big its footprint is; "passable" / "shootThrough" here override that for these objects (stored only when they differ from the type). "scale" (a number or a [min, max] range, 0.6 .. 1.6) scales the picture and the footprint; "flip" mirrors it ("random" = a coin flip each); "color" is the intended colour of the prop (a hex, a list, { from, to } or { base, variants, spread }: the game tints the picture towards it; without a colour the prop has the type\'s own colour). ' +
      'Positions are not moved or checked against obstacles here: a solid prop needs room around it (validate: decor.in_obstacle, obst.sealed_gap, reach.*), and "edgeMargin" drops positions closer than that to the territory edge. Random placement with clearances over an area is "scatter" with a decor template. All the props of one op are one feature ("as"): re-applying it replaces them.',
    params: {
      type: { type: 'string', required: true, minLength: 1, maxLength: 40, description: 'The decor type id (query <map> decor).' },
      at: P.point('One prop at this point: [x, y], {x, y}, "@name" or a selector object. This is the FOOT of the sprite (its bottom centre).'),
      points: { type: 'array', minItems: 1, maxItems: MAX_POINTS, items: P.point('A point: [x, y], {x, y} or "@name".'), description: 'One prop at each of these points, in order.' },
      along: {
        type: 'object',
        description: 'A line of props along a path.',
        properties: {
          path: P.pathOf('The path (at least 2 points, or an "@ref" outline): [[x, y], ...].', 2, { required: true }),
          spacing: { type: 'number', required: true, min: SPACING_MIN, max: 4000, description: 'Distance between neighbouring props along the path, in world units.' },
          start: { type: 'number', min: 0, max: 100000, default: 0, description: 'Arc length of the first prop (the path start is 0).' },
          end: { type: 'number', min: 0, max: 100000, default: 0, description: 'Keep this much of the path END free of props (open paths).' },
          closed: { type: 'boolean', default: false, description: 'true: the path is a ring (the last point joins the first) and the line wraps around it.' },
          jitter: { type: 'number', min: 0, max: 400, default: 0, description: 'Move each prop by a random amount up to this many units in x and y (seeded), so the line is not mechanical.' },
        },
      },
      color: { type: 'any', description: 'The intended colour: "#hex", a list of them (a palette), { from, to } (a random mix) or { base, variants, spread }. Without one the prop keeps the type\'s base colour.' },
      colorBy: { type: 'string', enum: ['random', 'noise', 'cycle'], description: 'How a colour list is used: random per prop, a smooth noise field (neighbours alike), or in turn.' },
      scale: { type: 'any', description: `The scale: a number or a [min, max] range within ${DECOR_SCALE_MIN} .. ${DECOR_SCALE_MAX} (default 1; it scales the picture and the footprint).` },
      flip: { type: 'any', description: 'true (mirrored), false, or "random" (each prop a coin flip). Default false.' },
      passable: { type: 'boolean', description: 'true / false: override whether these props can be walked through (default: the type\'s own).' },
      shootThrough: { type: 'boolean', description: 'true / false: override whether shots and sight pass these props (default: the type\'s own).' },
      edgeMargin: { type: 'number', min: 0, max: 2000, description: 'Drop positions that lie outside the territory or closer than this to its edge (default: keep every position; a prop outside the territory is reported by the territory policy).' },
      name: P.name('A name for the props; with {n} each gets its number from 1 (default: no name).'),
      extra: P.extra,
      order: P.order,
    },
    check(p, path, errors) {
      P.exactlyOne(p, ['at', 'points', 'along'], path, errors);
      if (p.color !== undefined) checkColor(p.color, `${path}.color`, errors);
      if (p.colorBy !== undefined && (p.color === undefined || typeof p.color === 'string')) errors.push({ path: `${path}.colorBy`, message: 'colorBy needs a colour list or a { from, to } mix' });
      if (p.scale !== undefined) checkDecorScale(p.scale, `${path}.scale`, errors);
      if (p.flip !== undefined) checkDecorFlip(p.flip, `${path}.flip`, errors);
    },
    example: { op: 'decor.add', as: 'crossroads-sign', type: 'signpost', at: [0, -320] },
    run(ctx, p) {
      const type = ctx.resolveDecorType(p.type, 'type'); // before anything else: an unknown type fails the op
      // ---- the positions ----
      let spots;
      if (p.at !== undefined) spots = [ctx.point(p.at, 'at')];
      else if (p.points !== undefined) spots = p.points.map((pt, i) => ctx.point(pt, `points[${i}]`));
      else {
        const a = p.along;
        const path = ctx.path(a.path, 'along.path');
        if (path.length < 2) ctx.fail(OPS_CODES.E_PARAM, 'along.path: needs at least 2 points');
        spots = alongPositions(path, { spacing: a.spacing, start: a.start ?? 0, end: a.end ?? 0, closed: a.closed === true });
        if (spots.length > MAX_POINTS) ctx.fail(OPS_CODES.E_PARAM, `along: more than ${MAX_POINTS} props (path length / spacing); raise the spacing`);
      }
      if (spots.length + ctx.model.decor.length > DECOR_LIMIT) ctx.warn(OPS_CODES.W_MAP_LIMIT, `the map would hold ${spots.length + ctx.model.decor.length} decor objects (limit ${DECOR_LIMIT})`, { hint: 'use fewer, larger props; validate reports more than the limit as an error' });
      // ---- one per spot ----
      const palette = preparePalette(p.color);
      const noise = makeNoise(`color:${ctx.seedKey}`);
      const jitter = p.along?.jitter ?? 0;
      let skipped = 0;
      let placed = 0;
      spots.forEach((spot, k) => {
        const rng = ctx.rngFor(`d:${k}`); // one stream per prop NUMBER: adding props at the end never moves the earlier ones
        let x = spot.x;
        let y = spot.y;
        if (jitter > 0) {
          x += rng.range(-jitter, jitter);
          y += rng.range(-jitter, jitter);
        }
        x = Math.round(x);
        y = Math.round(y);
        if (p.edgeMargin !== undefined && ctx.territory && !(ctx.territory.contains({ x, y }) && ctx.territory.distanceToBoundary({ x, y }) >= p.edgeMargin)) {
          skipped += 1;
          return;
        }
        const { scale, flip } = rollDecorLook(p, rng);
        const color = pickColor(palette, p.colorBy, k, rng, noise.fbm2(2, x / 700, y / 700));
        const name = p.name === undefined ? undefined : P.applyName(p.name, placed + 1);
        ctx.part(`i${k}`, () => ctx.emit.decor({ type: p.type, x, y, color, scale, flip, name, passable: p.passable, shootThrough: p.shootThrough, typeDefaults: type, extra: p.extra }), { group: false });
        placed += 1;
      });
      if (placed === 0 && spots.length > 0) ctx.warn(OPS_CODES.W_CREATED_NOTHING, `all ${spots.length} position(s) were dropped by edgeMargin ${p.edgeMargin}`, { hint: 'lower edgeMargin or move the positions inside the territory' });
      return {
        summary: `placed ${placed} ${p.type}${skipped > 0 ? `, dropped ${skipped} outside the edge margin` : ''}`,
        details: { type: p.type, placed, skipped, blocksWalking: !(typeof p.passable === 'boolean' ? p.passable : type.passable), blocksShots: !(typeof p.shootThrough === 'boolean' ? p.shootThrough : type.shootThrough) },
      };
    },
  },
];
