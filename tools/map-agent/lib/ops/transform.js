// Per-kind geometry edits on the RAW shape objects of the MapModel (translate, rotate, reference point).
//
// Rules that keep the "unknown fields survive" guarantee: vertices are mutated IN PLACE (a polygon vertex may carry
// extra fields such as z), nothing is rebuilt from a whitelist, and every coordinate is rounded to a whole number
// (rect/grid centre, point, vertices, road path, polygon holes). A road moves/rotates its `points` (the strip) AND
// `road.path` (the centre line it is regenerated from); rects/grids keep width/height and only turn `rotationDeg`.

import { rotatePoint, normalizeDeg, centroid } from '../geom/poly.js';

const isXY = (p) => p && typeof p.x === 'number' && typeof p.y === 'number';

function eachVertex(raw, kind, fn) {
  for (const p of raw.points ?? []) fn(p);
  if (Array.isArray(raw.holes)) for (const hole of raw.holes) if (Array.isArray(hole)) for (const p of hole) if (isXY(p)) fn(p);
  if (kind === 'road' && raw.road && Array.isArray(raw.road.path)) for (const p of raw.road.path) if (isXY(p)) fn(p);
}

/**
 * Moves a shape by whole-number (dx, dy), in place.
 * @param {any} raw the live shape object
 * @param {import('../doc/shapes.js').ShapeKind} kind
 * @param {number} dx
 * @param {number} dy
 */
export function translateShape(raw, kind, dx, dy) {
  if (kind === 'rect' || kind === 'grid') {
    raw.centerX += dx;
    raw.centerY += dy;
  } else if (kind === 'point' || kind === 'decor') {
    raw.x += dx;
    raw.y += dy;
  } else {
    eachVertex(raw, kind, (p) => {
      p.x += dx;
      p.y += dy;
    });
  }
}

/**
 * Rotates a shape by `deg` degrees (clockwise on screen) around `pivot`, in place; results are whole numbers.
 * Rects and grids orbit their centre and add `deg` to rotationDeg (an integer: a fractional result is rounded and
 * reported).
 * @param {any} raw
 * @param {import('../doc/shapes.js').ShapeKind} kind
 * @param {number} deg
 * @param {{ x: number, y: number }} pivot
 * @returns {{ roundedRotation: boolean }}
 */
export function rotateShape(raw, kind, deg, pivot) {
  const turn = (p) => {
    const q = rotatePoint(p, deg, pivot);
    p.x = Math.round(q.x);
    p.y = Math.round(q.y);
  };
  if (kind === 'rect' || kind === 'grid') {
    const c = { x: raw.centerX, y: raw.centerY };
    turn(c);
    raw.centerX = c.x;
    raw.centerY = c.y;
    const next = raw.rotationDeg + deg;
    raw.rotationDeg = normalizeDeg(Math.round(next));
    return { roundedRotation: !Number.isInteger(next) };
  }
  if (kind === 'point' || kind === 'decor') {
    turn(raw); // a decor object orbits the pivot but never turns itself: a billboard stays upright
    return { roundedRotation: false };
  }
  eachVertex(raw, kind, turn);
  return { roundedRotation: false };
}

/**
 * The point a shape is positioned by: a point's own position, a rect/grid centre, the centroid of any other outline.
 * @param {import('../doc/shapes.js').Shape} shape
 * @returns {{ x: number, y: number }}
 */
export function referencePoint(shape) {
  if (shape.point) return { x: shape.point.x, y: shape.point.y };
  if (shape.kind === 'rect' || shape.kind === 'grid') return { x: shape.raw.centerX, y: shape.raw.centerY };
  return centroid(shape.polygon);
}

/** Mean of the reference points of several shapes (the pivot / anchor of a group). */
export function meanReference(shapes) {
  const pts = shapes.map(referencePoint);
  return { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length };
}
