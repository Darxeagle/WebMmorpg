// Territory: the explicit playable shape of a map (what used to be "the union of Voronoi cells"). It is fed to the
// existing compileMap/compileClientMap as `cellPolygons = territory.polygons`, persisted next to the working
// copy as territory.json, and published as `<id>.territory.json` (server and client ignore it).
//
// File format (version 1):  { "version": 1, "kind": "rect"|"blob"|"polygon", "spec": "<spec string>",
//                              "polygons": [[{x,y}, ...]], "fingerprint": "<16 hex>" }
//
// Invariants (enforced on construction, so a Territory object is always valid):
//   - at least one polygon; each has >= 3 vertices, integer coordinates, non-zero area, no self-intersection
//   - every polygon is wound clockwise on screen (signedArea > 0), like every polygon the editor creates
//   - the fingerprint is the first 16 hex chars of sha256 over the normalised polygons, so equal geometry has
//     an equal fingerprint whatever spec produced it

import path from 'node:path';
import { AgentError } from '../kernel/errors.js';
import { sha256Hex } from '../kernel/hash.js';
import * as fsx from '../kernel/fsStore.js';
import { ensureClockwise, pointInPolygon } from '../bridge/editorBridge.js';
import { rectPoints, blob, polygonProblems, boundsOfAll, distanceToBoundary, totalArea, toRegions, roundRing } from '../geom/poly.js';
import { booleanRegions, offsetRegions, union } from '../geom/clip.js';
import { parseTerritorySpec } from './specs.js';

/** @typedef {import('../geom/poly.js').Point} Point */
/** @typedef {import('../geom/poly.js').Bounds} Bounds */
/** @typedef {import('../geom/poly.js').ExPolygon} ExPolygon */

export const TERRITORY_VERSION = 1;
const KINDS = ['rect', 'blob', 'polygon'];

function fingerprintOf(polygons) {
  return sha256Hex(JSON.stringify(polygons)).slice(0, 16);
}

/** Rounds to whole numbers, drops consecutive duplicate vertices and a repeated closing vertex, winds clockwise. */
function normalizePolygon(points) {
  return ensureClockwise(roundRing(points));
}

function pointsFromJsonValue(value) {
  // [{x,y}] | [[x,y]] -> [{x,y}]; anything else -> null
  if (!Array.isArray(value)) return null;
  const out = [];
  for (const p of value) {
    if (Array.isArray(p) && p.length >= 2) out.push({ x: Number(p[0]), y: Number(p[1]) });
    else if (p && typeof p === 'object') out.push({ x: Number(p.x), y: Number(p.y) });
    else return null;
  }
  return out;
}

export class Territory {
  /**
   * Prefer the static constructors. `polygons` are normalised and validated here.
   * @param {{ kind: 'rect'|'blob'|'polygon', spec: string, polygons: Point[][] }} init
   * @throws {AgentError} TERR-003 for an invalid polygon
   */
  constructor({ kind, spec, polygons }) {
    if (!KINDS.includes(kind)) throw new AgentError('TERR-004', `unknown territory kind ${JSON.stringify(kind)}`, { where: { kind: 'territory' } });
    if (!Array.isArray(polygons) || polygons.length === 0) {
      throw new AgentError('TERR-003', 'a territory needs at least one polygon', { where: { kind: 'territory' } });
    }
    const normalized = polygons.map((p) => normalizePolygon(Array.isArray(p) ? p : []));
    normalized.forEach((poly, i) => {
      const problems = polygonProblems(poly);
      if (problems.length > 0) {
        throw new AgentError('TERR-003', `territory polygon ${i} is invalid: ${problems.join(', ')}`, {
          where: { kind: 'territory', index: i },
          hint: 'a territory polygon needs >= 3 distinct vertices, a non-zero area and no crossing edges',
        });
      }
    });
    /** @type {'rect'|'blob'|'polygon'} */
    this.kind = kind;
    /** The spec string that produced it (informational; the polygons are the source of truth). */
    this.spec = spec;
    /** @type {Point[][]} */
    this.polygons = normalized;
    /** First 16 hex chars of sha256 over the polygons. */
    this.fingerprint = fingerprintOf(normalized);
    this._area = null;
    this._region = null;
    this._union = null;
    this._insets = new Map();
  }

  // ---- constructors ---------------------------------------------------------------------------------

  /**
   * Builds a territory from a spec string (see specs.js). `polygon:<file>` is read relative to `cwd`; the file
   * holds `[{x,y},...]`, `[[x,y],...]`, `{ "points": [...] }` or `{ "polygons": [[...], ...] }`.
   * @param {string} spec
   * @param {{ cwd?: string }} [opts]
   * @returns {Territory}
   * @throws {AgentError} TERR-001/002/003/006
   */
  static fromSpec(spec, { cwd = process.cwd() } = {}) {
    const parsed = parseTerritorySpec(spec);
    const text = spec.trim();
    if (parsed.kind === 'rect') {
      return new Territory({ kind: 'rect', spec: text, polygons: [rectPoints(parsed.width, parsed.height, parsed.cx, parsed.cy)] });
    }
    if (parsed.kind === 'blob') {
      return new Territory({ kind: 'blob', spec: text, polygons: [blob({ width: parsed.width, height: parsed.height, seed: parsed.seed, cx: parsed.cx, cy: parsed.cy })] });
    }
    const file = path.resolve(cwd, parsed.file);
    let json;
    try {
      const fileText = fsx.readTextIfExists(file);
      if (fileText === null) throw Object.assign(new Error('file not found'), { code: 'ENOENT' });
      json = fsx.parseJsonText(fileText);
    } catch (err) {
      throw new AgentError('TERR-002', `cannot read polygon file ${parsed.file}: ${err.code === 'ENOENT' ? 'file not found' : err.message}`, { where: { kind: 'file', name: parsed.file } });
    }
    let polygons;
    const single = pointsFromJsonValue(Array.isArray(json) ? json : json?.points);
    if (single) polygons = [single];
    else if (Array.isArray(json?.polygons)) polygons = json.polygons.map(pointsFromJsonValue);
    if (!polygons || polygons.some((p) => p === null)) {
      throw new AgentError('TERR-002', `polygon file ${parsed.file} must contain [{x,y},...], [[x,y],...], {"points":[...]} or {"polygons":[[...],...]}`, { where: { kind: 'file', name: parsed.file } });
    }
    return new Territory({ kind: 'polygon', spec: text, polygons });
  }

  /**
   * API form of `polygon:`: one polygon given as points.
   * @param {Point[]} points
   * @param {{ spec?: string }} [opts]
   * @returns {Territory}
   */
  static fromPolygon(points, { spec = 'polygon:inline' } = {}) {
    return new Territory({ kind: 'polygon', spec, polygons: [points] });
  }

  /**
   * API form for several polygons (their union is the territory).
   * @param {Point[][]} polygons
   * @param {{ kind?: 'rect'|'blob'|'polygon', spec?: string }} [opts]
   * @returns {Territory}
   */
  static fromPolygons(polygons, { kind = 'polygon', spec = 'polygon:inline' } = {}) {
    return new Territory({ kind, spec, polygons });
  }

  /**
   * Rebuilds a territory from its file format and verifies the fingerprint.
   * @param {unknown} json parsed territory.json
   * @returns {Territory}
   * @throws {AgentError} TERR-004 for a malformed document or fingerprint mismatch
   */
  static fromJSON(json) {
    const fail = (why) => new AgentError('TERR-004', `territory.json is invalid: ${why}`, { where: { kind: 'file', name: 'territory.json' }, hint: 're-pin it with: territory <map> set <spec>' });
    if (!json || typeof json !== 'object') throw fail('not an object');
    if (json.version !== TERRITORY_VERSION) throw fail(`unsupported version ${JSON.stringify(json.version)}`);
    if (!KINDS.includes(json.kind)) throw fail(`unknown kind ${JSON.stringify(json.kind)}`);
    if (typeof json.spec !== 'string') throw fail('spec must be a string');
    if (!Array.isArray(json.polygons) || json.polygons.length === 0) throw fail('polygons must be a non-empty array');
    let territory;
    try {
      territory = new Territory({ kind: json.kind, spec: json.spec, polygons: json.polygons });
    } catch (err) {
      throw fail(err.message);
    }
    if (json.fingerprint !== territory.fingerprint) {
      throw fail(`fingerprint mismatch (file says ${JSON.stringify(json.fingerprint)}, geometry hashes to ${territory.fingerprint}): the file was edited by hand`);
    }
    return territory;
  }

  /**
   * Reads territory.json.
   * @param {string} file
   * @returns {Territory}
   * @throws {AgentError} TERR-005 when missing, TERR-004 when invalid
   */
  static load(file) {
    const text = fsx.readTextIfExists(file);
    if (text === null) {
      throw new AgentError('TERR-005', 'the map has no territory.json', { where: { kind: 'file', name: path.basename(file) }, hint: 'set one with: territory <map> set <spec>' });
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch (err) {
      throw new AgentError('TERR-004', `territory.json is not valid JSON: ${err.message}`, { where: { kind: 'file', name: path.basename(file) } });
    }
    return Territory.fromJSON(json);
  }

  // ---- persistence ----------------------------------------------------------------------------------

  /** @returns {{ version: number, kind: string, spec: string, polygons: Point[][], fingerprint: string }} */
  toJSON() {
    return { version: TERRITORY_VERSION, kind: this.kind, spec: this.spec, polygons: this.polygons, fingerprint: this.fingerprint };
  }

  /** The exact text written to territory.json / `<id>.territory.json` (2-space JSON, no trailing newline). */
  serialize() {
    return JSON.stringify(this.toJSON(), null, 2);
  }

  /** Atomic write of territory.json (through kernel/fsStore). */
  save(file) {
    fsx.writeFileAtomic(file, this.serialize());
  }

  // ---- queries --------------------------------------------------------------------------------------

  /** Bounding box of all polygons. @returns {Bounds} */
  get bounds() {
    return boundsOfAll(this.polygons);
  }

  /** The polygons as a region (ExPolygon[] without holes; overlapping polygons are NOT merged: use union(polygons) for that). */
  get region() {
    if (this._region === null) this._region = toRegions(this.polygons);
    return this._region;
  }

  /** The union of the polygons as a region (holes where the polygons enclose a courtyard). A single polygon stays as it is, so the common case never touches Clipper. Cached. */
  get unionRegion() {
    if (this._union === null) this._union = this.polygons.length === 1 ? this.region : union(this.polygons);
    return this._union;
  }

  /** Area of the territory (union of the polygons), in square world units. */
  get area() {
    if (this._area === null) this._area = totalArea(this.unionRegion);
    return this._area;
  }

  /** Centre of the bounding box (what compileClientMap reports as `center`). @returns {Point} */
  get center() {
    const b = this.bounds;
    return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  }

  /** True when `pt` lies inside any polygon (boundary points count as inside for pointInPolygon's nonzero rule). */
  contains(pt) {
    return this.polygons.some((poly) => pointInPolygon(pt, poly));
  }

  /** Shortest distance from `pt` to any territory edge, inside or outside (always >= 0). Combine with contains(). */
  distanceToBoundary(pt) {
    return Math.min(...this.polygons.map((poly) => distanceToBoundary(pt, poly)));
  }

  /**
   * The territory moved `inset` world units inwards (the union of the polygons offset by -inset). Cached per inset and join: the next op of a batch asks for the same
   * one again. `inset` 0 is the territory itself.
   * @param {number} inset >= 0
   * @param {'miter'|'round'|'square'} [join] the join at the corners of the edge (miter keeps the vertex count of the edge)
   * @returns {ExPolygon[]}
   */
  insetRegion(inset, join = 'miter') {
    if (!(inset > 0)) return this.region;
    const key = `${join}:${inset}`;
    if (!this._insets.has(key)) this._insets.set(key, offsetRegions(this.unionRegion, -inset, { join }));
    return this._insets.get(key);
  }

  /**
   * THE way to cut regions at the territory edge: the part of `regions` inside the territory, or inside the edge moved `inset` units inwards.
   * @param {ExPolygon[]} regions
   * @param {{ inset?: number, join?: 'miter'|'round'|'square' }} [opts]
   * @returns {ExPolygon[]} [] when nothing lies inside
   */
  clipRegions(regions, { inset = 0, join = 'miter' } = {}) {
    return booleanRegions('intersect', regions, this.insetRegion(inset, join));
  }

  /**
   * Every territory edge as a segment (all edges are hard world edges: the navmesh simply ends there).
   * @returns {{ a: Point, b: Point, polygon: number, index: number }[]}
   */
  edges() {
    const out = [];
    this.polygons.forEach((poly, polygon) => {
      poly.forEach((a, index) => out.push({ a, b: poly[(index + 1) % poly.length], polygon, index }));
    });
    return out;
  }

  /** Short summary for command results. */
  describe() {
    const b = this.bounds;
    return { kind: this.kind, spec: this.spec, polygons: this.polygons.length, vertices: this.polygons.reduce((n, p) => n + p.length, 0), bounds: b, width: b.maxX - b.minX, height: b.maxY - b.minY, area: Math.round(this.area), fingerprint: this.fingerprint };
  }
}
