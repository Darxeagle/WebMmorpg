// Which part of the world a preview shows: the whole territory, a crop rectangle, a centre + zoom, or the
// surroundings of some shapes (ids or exact names). Pure functions of (spec, model, territory).
//
// Window spec (what the command builds from its flags; the library takes the same object):
//   { kind: 'territory', pad? }                  the territory bounds + 3% margin (the overview)
//   { kind: 'content', pad? }                    territory and every shape together
//   { kind: 'crop', x, y, w, h }                 a world rectangle
//   { kind: 'center', x, y, zoom }               centred on a world point at `zoom` pixels per world unit
//   { kind: 'around', refs, pad?, minSize? }     the bounds of the shapes named by `refs`, +25%, at least 600 units
//   { kind: 'bbox', bbox, pad? }                 an explicit bounding box
//
// resolveWindow() returns what makeViewport() takes ({ bbox } or { center, unitsPerPx }) plus a description.

import { AgentError } from '../kernel/errors.js';
import { asciiSafe } from '../kernel/diagnostics.js';
import { iterShapes, shapeBounds } from '../doc/shapes.js';
import { boundsOfAll } from '../geom/poly.js';
import './codes.js';

const DEFAULT_TERRITORY_PAD = 0.03;
const DEFAULT_AROUND_PAD = 0.25;
export const DEFAULT_MIN_SIZE = 600;

/** @typedef {{ minX: number, minY: number, maxX: number, maxY: number }} BBox */

/** Union of two bboxes (either may be null). @returns {BBox|null} */
export function unionBox(a, b) {
  if (!a) return b ?? null;
  if (!b) return a;
  return { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) };
}

/** `box` grown by `fraction` of its larger side on every side. */
export function padBox(box, fraction) {
  const m = Math.max(box.maxX - box.minX, box.maxY - box.minY) * fraction;
  return { minX: box.minX - m, minY: box.minY - m, maxX: box.maxX + m, maxY: box.maxY + m };
}

/** `box` grown (about its centre) so that both sides are at least `minSize`. */
export function atLeast(box, minSize) {
  let { minX, minY, maxX, maxY } = box;
  if (maxX - minX < minSize) {
    const c = (minX + maxX) / 2;
    minX = c - minSize / 2;
    maxX = c + minSize / 2;
  }
  if (maxY - minY < minSize) {
    const c = (minY + maxY) / 2;
    minY = c - minSize / 2;
    maxY = c + minSize / 2;
  }
  return { minX, minY, maxX, maxY };
}

export function boxesOverlap(a, b) {
  return a.maxX >= b.minX && a.minX <= b.maxX && a.maxY >= b.minY && a.minY <= b.maxY;
}

const boxArea = (b) => Math.max(0, b.maxX - b.minX) * Math.max(0, b.maxY - b.minY);
const boxCentre = (b) => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });

/**
 * Splits boxes into at most `k` spatial clusters (k-means on the box centres, deterministic: farthest-point start from the biggest
 * box, 10 rounds) and returns each cluster's union box and member count, biggest cluster first. Unlike merging overlapping boxes
 * this cannot grow one giant box out of a chain of overlapping ones, which is what the changes of a whole-map batch look like.
 * @param {BBox[]} boxes
 * @param {number} k
 * @returns {Array<{ box: BBox, centre: { x: number, y: number }, count: number }>} `centre`: the mean of the member centres
 */
export function clusterBoxes(boxes, k) {
  const items = boxes.filter(Boolean).map((box) => ({ box, c: boxCentre(box) }));
  if (items.length === 0 || k < 1) return [];
  const want = Math.min(k, items.length);
  // farthest-point initialisation, starting from the biggest box (ties: the first)
  const seeds = [items.reduce((a, b) => (boxArea(b.box) > boxArea(a.box) ? b : a)).c];
  while (seeds.length < want) {
    let far = null, farD = -1;
    for (const it of items) {
      const d = Math.min(...seeds.map((s) => Math.hypot(it.c.x - s.x, it.c.y - s.y)));
      if (d > farD) {
        farD = d;
        far = it;
      }
    }
    seeds.push(far.c);
  }
  let centres = seeds;
  let assign = new Array(items.length).fill(0);
  for (let round = 0; round < 10; round++) {
    assign = items.map((it) => {
      let best = 0, bestD = Infinity;
      centres.forEach((c, i) => {
        const d = Math.hypot(it.c.x - c.x, it.c.y - c.y);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      return best;
    });
    const next = centres.map((c, i) => {
      const mine = items.filter((_, j) => assign[j] === i);
      return mine.length === 0 ? c : { x: mine.reduce((t, m) => t + m.c.x, 0) / mine.length, y: mine.reduce((t, m) => t + m.c.y, 0) / mine.length };
    });
    if (next.every((c, i) => c.x === centres[i].x && c.y === centres[i].y)) break;
    centres = next;
  }
  const clusters = centres.map((_, i) => {
    const mine = items.filter((_it, j) => assign[j] === i);
    return { box: mine.reduce((u, m) => unionBox(u, m.box), null), centre: { x: mine.reduce((t, m) => t + m.c.x, 0) / mine.length, y: mine.reduce((t, m) => t + m.c.y, 0) / mine.length }, count: mine.length };
  }).filter((c) => c.count > 0);
  return clusters.sort((a, b) => b.count - a.count || a.box.minY - b.box.minY || a.box.minX - b.box.minX);
}

/**
 * Finds shapes by id (exact), else by exact name, else by case-insensitive name. Every shape kind counts
 * (baked obstacles too, by id). An empty name never matches.
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {string[]} refs
 * @returns {{ shapes: import('../doc/shapes.js').Shape[], notFound: string[], ambiguous: { ref: string, count: number }[] }}
 */
export function resolveRefs(model, refs) {
  const byId = new Map();
  const byName = new Map();
  const byLower = new Map();
  for (const shape of iterShapes(model)) {
    if (shape.id !== undefined && !byId.has(shape.id)) byId.set(shape.id, shape);
    if (shape.name !== '') {
      if (!byName.has(shape.name)) byName.set(shape.name, []);
      byName.get(shape.name).push(shape);
      const low = shape.name.toLowerCase();
      if (!byLower.has(low)) byLower.set(low, []);
      byLower.get(low).push(shape);
    }
  }
  const shapes = [];
  const seen = new Set();
  const notFound = [];
  const ambiguous = [];
  const add = (list) => {
    for (const s of list) {
      if (!seen.has(s)) {
        seen.add(s);
        shapes.push(s);
      }
    }
  };
  for (const ref of refs ?? []) {
    const text = String(ref);
    if (byId.has(text)) add([byId.get(text)]);
    else if (byName.has(text)) {
      add(byName.get(text));
      if (byName.get(text).length > 1) ambiguous.push({ ref: text, count: byName.get(text).length });
    } else if (byLower.has(text.toLowerCase())) {
      add(byLower.get(text.toLowerCase()));
      if (byLower.get(text.toLowerCase()).length > 1) ambiguous.push({ ref: text, count: byLower.get(text.toLowerCase()).length });
    } else notFound.push(text);
  }
  return { shapes, notFound, ambiguous };
}

/** shapeBounds() that never throws and never returns non-finite numbers (null instead). @returns {BBox|null} */
export function safeShapeBounds(shape) {
  try {
    const b = shapeBounds(shape);
    return [b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite) ? b : null;
  } catch {
    return null;
  }
}

/** Bounding box of the territory and every non-derived shape. @returns {BBox} */
export function contentBounds(model, territory) {
  let box = boundsOfAll(territory.polygons);
  for (const shape of iterShapes(model)) {
    if (shape.kind === 'bakedObstacle') continue;
    const b = safeShapeBounds(shape);
    if (b) box = unionBox(box, b);
  }
  return box;
}

function invalid(message, hint) {
  return new AgentError('PRV-001', message, { where: { kind: 'param' }, hint });
}

/**
 * Turns a window spec into the input of makeViewport().
 * @param {object} spec see the header of this file
 * @param {{ model: import('../bridge/editorBridge.js').MapModel, territory: { polygons: {x:number,y:number}[][] } }} env
 * @returns {{ viewport: { bbox: BBox } | { center: {x:number,y:number}, unitsPerPx: number }, kind: string, description: string, shapes?: import('../doc/shapes.js').Shape[], notFound?: string[] }}
 * @throws {AgentError} PRV-001 for a malformed spec, PRV-003 when `around` matches nothing
 */
export function resolveWindow(spec, { model, territory }) {
  const s = spec ?? { kind: 'territory' };
  switch (s.kind) {
    case 'territory': {
      const box = padBox(boundsOfAll(territory.polygons), s.pad ?? DEFAULT_TERRITORY_PAD);
      return { viewport: { bbox: box }, kind: 'territory', description: 'the whole territory' };
    }
    case 'content': {
      const box = padBox(contentBounds(model, territory), s.pad ?? DEFAULT_TERRITORY_PAD);
      return { viewport: { bbox: box }, kind: 'content', description: 'the territory and all shapes' };
    }
    case 'raw': {
      return { viewport: s.viewport, kind: 'raw', description: s.description ?? 'a fixed viewport' };
    }
    case 'bbox': {
      const box = s.pad ? padBox(s.bbox, s.pad) : s.bbox;
      return { viewport: { bbox: box }, kind: 'bbox', description: 'a world rectangle' };
    }
    case 'crop': {
      const { x, y, w, h } = s;
      if (![x, y, w, h].every(Number.isFinite) || !(w > 0) || !(h > 0)) throw invalid(`crop needs finite x,y and positive w,h, got ${asciiSafe(JSON.stringify([x, y, w, h]))}`, 'example: --crop 0,0,800,600 (world units: x,y of the top-left corner, then width and height)');
      return { viewport: { bbox: { minX: x, minY: y, maxX: x + w, maxY: y + h } }, kind: 'crop', description: `crop x ${x}..${x + w}, y ${y}..${y + h}` };
    }
    case 'center': {
      const { x, y, zoom } = s;
      if (![x, y, zoom].every(Number.isFinite) || !(zoom > 0)) throw invalid(`center needs finite x,y and a positive zoom (pixels per world unit), got ${asciiSafe(JSON.stringify([x, y, zoom]))}`, 'example: --center 0,0 --zoom 1.5');
      return { viewport: { center: { x, y }, unitsPerPx: 1 / zoom }, kind: 'center', description: `centred on (${x}, ${y}) at ${zoom} px per unit` };
    }
    case 'around': {
      const { shapes, notFound } = resolveRefs(model, s.refs ?? []);
      if (shapes.length === 0) {
        throw new AgentError('PRV-003', `no shape matches ${asciiSafe(JSON.stringify(s.refs ?? []))}`, { where: { kind: 'param', name: 'around' }, hint: 'use a shape id, or an exact zone/point/shape name (names are matched case-insensitively as a fallback)' });
      }
      let box = null;
      for (const shape of shapes) box = unionBox(box, safeShapeBounds(shape));
      if (!box) throw new AgentError('PRV-003', 'the matching shapes have no usable geometry', { where: { kind: 'param', name: 'around' } });
      box = atLeast(padBox(box, s.pad ?? DEFAULT_AROUND_PAD), s.minSize ?? DEFAULT_MIN_SIZE);
      return { viewport: { bbox: box }, kind: 'around', description: `around ${shapes.length} shape(s)`, shapes, notFound };
    }
    default:
      throw invalid(`unknown window kind ${asciiSafe(JSON.stringify(s.kind))}`, 'kinds: territory, content, crop, center, around, bbox');
  }
}
