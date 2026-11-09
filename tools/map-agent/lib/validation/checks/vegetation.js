// forest.* and bushes.*: the vegetation polygons (obstacle polygons labelled exactly kind "Forest" or "Bushes", one row each of the editor core table VEGETATION_KINDS, model/vegetation.js,
// and tools/map-agent/lib/ops/README.forest.md). The compile keeps a vegetation polygon out of the drawn walls and the client lays plants out on it, so what can go wrong is on the
// authoring side: a label that is almost right (the polygon is then a plain wall), flags that make the polygon do the wrong thing (a forest that does not block, a thicket that does), and
// a forest too thin to hold any tree. The checks are written ONCE and run per row of the table (`<word>.kind`, `<word>.flags`, and `<word>.thin` for the kinds that need a minimum width);
// the catalogue rows with the codes are in codes.js, and a row of the table without wording here is a programming error that fails at import time.
//
// The checks that say a polygon stands on a Spawn, a Home, a zone or a road are the existing ones (reach.*, decor.in_obstacle, road.crosses_obstacle ...): for them vegetation is an
// obstacle (a Bushes with its flags is not, by the ordinary flag rule), nothing is duplicated here.

import { VEGETATION_KINDS, polygonBounds, polygonsOfKind } from '../../bridge/editorBridge.js';
import { offsetRegions, booleanRegions } from '../../geom/clip.js';
import { totalArea } from '../../geom/poly.js';
import { makeFinding, q } from '../report.js';
import { subjectOf, centreOfPoints } from './util.js';

/**
 * A forest thinner than 2 x this radius is a sliver (the documented minimum width is 36 = 2 x 18): an erosion by it leaves nothing. The client no longer draws trees (the
 * parchment look draws a forest as one wash, see lib/ops/README.forest.md) and no client constant pins this width any more: it is a toolkit authoring rule, kept as it was.
 */
export const FOREST_THIN_RADIUS = 18;

/** The kinds that have a minimum width (check `<word>.thin`), and the erosion radius that must leave something. Bushes have none: the client draws at least one bush in any area. */
const THIN_RADIUS = Object.freeze({ Forest: FOREST_THIN_RADIUS });

/** What the messages say per kind: what the polygon is called, what it is meant to do, which op makes it. */
const WORDING = Object.freeze({
  Forest: Object.freeze({
    noun: 'forest',
    plain: 'ordinary wall (drawn as a wall, no trees)',
    onlyPolygon: 'only an obstacle POLYGON can be a forest: it is drawn as a plain wall',
    op: 'forest.add',
    meant: 'a forest is meant to block walking and shots and to be drawn',
    flagFix: (flag) => `remove the flag (shape.set fields.${flag} = null); for a walk-through thicket use bushes.add, for a walk-through wood paint ground instead of making a forest`,
    rectFix: 'make the forest with forest.add (a polygon: { "type": "rect", ... } is a fine shape for it) and delete this one',
  }),
  Bushes: Object.freeze({
    noun: 'thicket',
    plain: 'ordinary wall (drawn as a wall, no bushes, and it blocks)',
    onlyPolygon: 'only an obstacle POLYGON can be bushes: it is drawn as a plain wall',
    op: 'bushes.add',
    meant: 'a thicket is meant to be walked and shot through (it must block nothing) and to be drawn',
    flagFix: () => 'make the thicket with bushes.add, or set the flags (shape.set fields.passable = true and fields.shootThrough = true) and remove invisible; for a wall of plants that blocks use forest.add',
    rectFix: 'make the thicket with bushes.add (a polygon: { "type": "rect", ... } is a fine shape for it) and delete this one',
  }),
});
for (const kind of Object.keys(VEGETATION_KINDS)) {
  if (!WORDING[kind]) throw new Error(`validation: the vegetation kind "${kind}" has no wording in checks/vegetation.js`);
}

const FLAGS = ['passable', 'shootThrough', 'invisible'];
/** What a flag that is SET does, in words (the message of `<word>.flags` when the kind is meant not to carry it). */
const FLAG_SET_EFFECT = {
  passable: 'passable (you can walk through it)',
  shootThrough: 'shootThrough (shots and sight pass it)',
  invisible: 'invisible (it is not drawn at all)',
};
/** What a flag that is MISSING does, in words (the message of `<word>.flags` when the kind is meant to carry it). */
const FLAG_MISSING_EFFECT = {
  passable: 'not passable (it blocks walking)',
  shootThrough: 'not shootThrough (it blocks shots and sight)',
};

/** The obstacle arrays with the kind word the messages use. */
const OBSTACLE_ARRAYS = [
  ['obstacleRects', 'rect'],
  ['obstaclePolygons', 'polygon'],
  ['grids', 'grid'],
];

/**
 * A label that was meant to be the label of `row` (a VEGETATION_KINDS row): the same word with another case, spaces around it or a plural "s" (the aliases of the row), but not the exact label.
 * @param {{ kind: string, aliases: readonly string[] }} row
 * @param {unknown} label
 */
export function isNearMiss(row, label) {
  return typeof label === 'string' && label !== row.kind && row.aliases.includes(label.trim().toLowerCase());
}

/** The polygons of one row (polygonsOfKind: the exact label and a ring of at least 3 points), as `[raw, index]` pairs of obstaclePolygons. */
const polygonsOf = (ctx, row) => polygonsOfKind(ctx.model, row).map((raw) => [raw, ctx.model.obstaclePolygons.indexOf(raw)]);

/** Whether two polygons merge in the compile (they overlap or touch): the client lays the plants out on the merged piece. */
function merges(a, b) {
  const ba = polygonBounds(a.points);
  const bb = polygonBounds(b.points);
  if (ba.maxX + 1 < bb.minX || bb.maxX + 1 < ba.minX || ba.maxY + 1 < bb.minY || bb.maxY + 1 < ba.minY) return false;
  const grown = offsetRegions([{ points: a.points, holes: [] }], 1);
  return totalArea(booleanRegions('intersect', grown, [{ points: b.points, holes: [] }])) > 0;
}

const usablePolygon = (points) => Array.isArray(points) && points.length >= 3 && points.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y));

/** `<word>.kind`: a near-miss label on any obstacle, or the exact label on a rect or grid. */
function kindCheck(row) {
  const w = WORDING[row.kind];
  const id = `${row.word}.kind`;
  return {
    id,
    run(ctx) {
      const out = [];
      for (const [array, word] of OBSTACLE_ARRAYS) {
        (ctx.model[array] ?? []).forEach((raw, index) => {
          const label = raw.kind;
          const exact = label === row.kind;
          if (word === 'polygon' ? !isNearMiss(row, label) : !(exact || isNearMiss(row, label))) return;
          const name = raw.name ? ` ${q(raw.name)}` : '';
          const message =
            word === 'polygon'
              ? `polygon${name} has the kind ${JSON.stringify(label)}, not exactly "${row.kind}": it is an ${w.plain}`
              : `${word}${name} carries the kind ${JSON.stringify(label)}, but ${w.onlyPolygon}`;
          out.push(
            makeFinding(id, message, {
              subject: subjectOf(word, raw, index),
              location: word === 'polygon' ? centreOfPoints(raw.points) : { x: raw.centerX, y: raw.centerY },
              data: { kind: label, shape: word },
              suggest: { text: word === 'polygon' ? `set the kind to exactly "${row.kind}" (shape.set fields.kind), or make it with ${w.op}` : w.rectFix },
            }),
          );
        });
      }
      return out;
    },
  };
}

/** `<word>.flags`: a polygon of the kind whose passable / shootThrough / invisible differ from what the kind is meant to carry. */
function flagsCheck(row) {
  const w = WORDING[row.kind];
  const id = `${row.word}.flags`;
  return {
    id,
    run(ctx) {
      const out = [];
      for (const [raw, index] of polygonsOf(ctx, row)) {
        const set = FLAGS.filter((flag) => raw[flag] === true && row.flags[flag] !== true); // carried but not meant to be (invisible is never meant)
        const missing = FLAGS.filter((flag) => row.flags[flag] === true && raw[flag] !== true);
        if (set.length === 0 && missing.length === 0) continue;
        const parts = [...set.map((f) => FLAG_SET_EFFECT[f]), ...missing.map((f) => FLAG_MISSING_EFFECT[f])];
        out.push(
          makeFinding(id, `${w.noun}${raw.name ? ` ${q(raw.name)}` : ''} is ${parts.join(' and ')}: ${w.meant}`, {
            subject: subjectOf('polygon', raw, index),
            location: centreOfPoints(raw.points),
            data: { flags: set, ...(missing.length > 0 ? { missing } : {}) },
            suggest: { text: w.flagFix(set[0]) },
          }),
        );
      }
      return out;
    },
  };
}

/** `<word>.thin`: a visible polygon of the kind that vanishes under an erosion by the radius of the kind (only the kinds in THIN_RADIUS). */
function thinCheck(row, radius) {
  const w = WORDING[row.kind];
  const id = `${row.word}.thin`;
  return {
    id,
    run(ctx) {
      const out = [];
      // the visible ones: an invisible polygon draws no plants at all (`<word>.flags` says so)
      const visible = polygonsOf(ctx, row).filter(([raw]) => raw.invisible !== true && usablePolygon(raw.points)).map(([raw]) => raw);
      for (const [raw, index] of polygonsOf(ctx, row)) {
        if (!visible.includes(raw)) continue;
        if (offsetRegions([{ points: raw.points, holes: [] }], -radius).length > 0) continue;
        if (visible.some((other) => other !== raw && merges(raw, other))) continue; // a thin piece that overlaps another one of its kind is part of a wider massif
        out.push(
          makeFinding(id, `${w.noun}${raw.name ? ` ${q(raw.name)}` : ''} is thinner than ${2 * radius} units everywhere: the game draws no trees on it (it still blocks)`, {
            subject: subjectOf('polygon', raw, index),
            location: centreOfPoints(raw.points),
            data: { minWidth: 2 * radius },
            suggest: { text: `make it at least ${2 * radius} units wide everywhere (a belt about 100+ units reads as a forest), or use a wall or a cliff for a thin barrier` },
          }),
        );
      }
      return out;
    },
  };
}

export const checks = Object.values(VEGETATION_KINDS).flatMap((row) => [kindCheck(row), flagsCheck(row), ...(THIN_RADIUS[row.kind] ? [thinCheck(row, THIN_RADIUS[row.kind])] : [])]);
