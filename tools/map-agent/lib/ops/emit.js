// THE emit choke point: the only place the ops track creates shapes. Every creation goes through MapModel.add*
// (rounding, defaults, id generation under the op's seeded-id scope), is recorded for the feature kernel / alias
// table / diff, and passes the same checks:
//
//   - regions (ShapeSpec results) become hole-free, integer, clockwise rings (hole split or OPS-007, round + repair)
//   - territory policy 'clip' (per shape kind, territoryPolicy.js) intersects polygons with the territory before they are created
//   - extra fields are written without ever touching protected keys (id, groupId, geometry)
//   - vertex counts are tracked for the > VERTEX_LIMIT vertices warning
//
// The naming contract (unique names, one Spawn, Home names) is enforced AFTER the op by lib/ops/guards.js on the
// resulting diff, so it also covers shape.set / shape.duplicate / future ops without each repeating the rules.

import { KIND_TO_ARRAY, gridDimensions } from '../bridge/editorBridge.js';
import { area, dedupePath, simplifyRing } from '../geom/poly.js';
import { splitHoles, roundAndRepair, strokePath } from '../geom/clip.js';
import { OPS_CODES } from './codes.js';
import { VERTEX_LIMIT, OBSTACLE_LIMIT, ROAD_ZONE_ORDER } from '../kernel/limits.js';
import { MAX_BATCH_CREATED, isProtectedField, jsonClone, isPlainObject } from './util.js';
import { decorColor } from '../decor/registry.js';
import { MATERIALS_GONE } from '../cli/schema.js';
import { groundEdgeProblem } from './params.js';

/** The data fields of a ground colour zone / road that carry range-checked numbers (the op param of `order` is `zoneOrder`). */
const GROUND_FIELDS = ['feather', 'edge', 'height', 'order'];

const defined = (fields) => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));

export class Emitter {
  /** @param {import('./context.js').OpContext} ctx */
  constructor(ctx) {
    this.ctx = ctx;
    /** @type {{ id: string, kind: string, array: string }[]} created shapes, in creation order */
    this.created = [];
    this.maxVertices = 0;
    this.vertices = 0;
    this.overLimit = 0;
    this.holesSplit = 0;
    this.repaired = 0;
    this.clippedAway = 0;
    /** outlines whose repair after rounding still lost a significant part of their area (geom/clip.js roundAndRepair): how many, and how much */
    this.lostRings = 0;
    this.lostArea = 0;
  }

  _record(kind, shape) {
    if (this.created.length >= this.ctx.createBudget) this.ctx.fail(OPS_CODES.E_BATCH_TOO_BIG, `the batch would create more than ${MAX_BATCH_CREATED} shapes`, { hint: `split the work into several smaller batches; a map should stay under ~${OBSTACLE_LIMIT} obstacles` });
    // `part`: the label path of the ctx.part() the shape was made in (null = the op's own shape); feature.js turns it into child features
    this.created.push({ id: shape.id, kind, array: KIND_TO_ARRAY[kind], part: this.ctx.partKey });
    const count = Array.isArray(shape.points) ? shape.points.length : 0;
    this.maxVertices = Math.max(this.maxVertices, count);
    this.vertices += count;
    if (count > VERTEX_LIMIT) this.overLimit += 1;
    return shape;
  }

  /** `extra` as validated, deep-copied inert fields (protected keys are an error, never silently dropped). */
  _extras(extra, rel, { ground = false } = {}) {
    if (extra === undefined) return {};
    if (!isPlainObject(extra)) this.ctx.fail(OPS_CODES.E_PARAM, `${rel}: expected an object of extra fields`);
    const out = {};
    for (const [key, value] of Object.entries(extra)) {
      if (ground && key === 'material') this.ctx.fail(OPS_CODES.E_PARAM, `${rel}.material: ${MATERIALS_GONE}`); // a ground zone is a polygon and a colour
      if (ground && GROUND_FIELDS.includes(key)) this._groundEdge({ [key === 'order' ? 'zoneOrder' : key]: value }, rel, true); // the optional edge tuning and relief: a number in range or an error
      if (isProtectedField(key, ground ? 'colorZone' : undefined)) this.ctx.fail(OPS_CODES.E_PROTECTED, `${rel}.${key}: "${key}" is identity/geometry and cannot be set as an extra field`, { hint: 'extra fields are for inert data such as tags' });
      out[key] = jsonClone(value);
    }
    return out;
  }

  /**
   * The optional `feather` / `edge` / `height` / `zoneOrder` of a ground colour zone or road as the fields to stamp (only the given ones; `zoneOrder` is stored as `order`, key order
   * feather, edge, height, order). A value that is not a number in range is an error (the ops validate their params first; this guards `extra` and the internal callers).
   * @param {{ feather?: number, edge?: number, height?: number, zoneOrder?: number }} given
   * @param {string} rel where the value came from, for the message
   * @param {boolean} [dataNames] the value came from `extra`, so a message names the data field (`order`) instead of the op param (`zoneOrder`)
   */
  _groundEdge({ feather, edge, height, zoneOrder }, rel = 'extra', dataNames = false) {
    const out = {};
    for (const [key, value] of Object.entries({ feather, edge, height, order: zoneOrder })) {
      if (value === undefined) continue;
      const problem = groundEdgeProblem(key, value);
      if (problem) this.ctx.fail(OPS_CODES.E_PARAM, `${rel}.${key === 'order' && !dataNames ? 'zoneOrder' : key}: ${problem}`);
      out[key] = value;
    }
    return out;
  }

  /** Writes extras + explicit inert fields onto a created shape (explicit fields win). `opts.ground`: the shape is a ground colour zone or road (a `material` extra is refused). */
  _stamp(shape, fields, extra, rel, opts) {
    Object.assign(shape, this._extras(extra, rel, opts), defined(fields));
    return shape;
  }

  // ---- single shapes ------------------------------------------------------------------------------------------

  /** @returns {object} the rect (`flags`: the obstacle flags that are true, see doc/shapes.js obstacleFlagsOf) */
  rect({ cx, cy, w, h, rot = 0, name, color, kind, npc, extra, flags }) {
    if (!Number.isInteger(rot)) this.ctx.warn(OPS_CODES.W_ROT_ROUNDED, `rotation ${rot} was rounded to ${Math.round(rot)} (rect rotationDeg is a whole number of degrees)`, { where: { kind: 'rect' } });
    const user = { ...this._extras(extra, 'extra'), ...defined({ name, color, kind, npc }), ...flags };
    const shape = this.ctx.model.addRect({ centerX: cx, centerY: cy, width: w, height: h, rotationDeg: rot, ...user });
    return this._record('rect', shape);
  }

  /** @returns {object} the grid (width/height are snapped by MapModel.addGrid to whole cells) */
  grid({ cx, cy, w, h, cellSize, rot = 0, color, name, walls, extra, flags }) {
    const ctx = this.ctx;
    const shape = ctx.model.addGrid({ centerX: cx, centerY: cy, width: w, height: h, color }, cellSize);
    if (Math.abs(shape.width - w) > 0.5 || Math.abs(shape.height - h) > 0.5) {
      ctx.warn(OPS_CODES.I_GRID_SNAPPED, `grid size ${w}x${h} was snapped to ${shape.width}x${shape.height} (whole cells of ${shape.cellSize})`, { level: 'info', where: { kind: 'grid', id: shape.id } });
    }
    if (!Number.isInteger(rot)) ctx.warn(OPS_CODES.W_ROT_ROUNDED, `rotation ${rot} was rounded to ${Math.round(rot)} (grid rotationDeg is a whole number of degrees)`, { where: { kind: 'grid', id: shape.id } });
    shape.rotationDeg = Math.round(rot);
    const { cols, rows } = gridDimensions(shape);
    for (const [r, c] of walls ?? []) {
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= rows || c >= cols) ctx.fail(OPS_CODES.E_PARAM, `walls: cell [${r}, ${c}] is outside the ${rows} x ${cols} grid (row, column)`);
      shape.walls[r * cols + c] = true;
    }
    this._stamp(shape, { name, color, ...flags }, extra, 'extra');
    return this._record('grid', shape);
  }

  /** @returns {object} the point */
  point({ x, y, name, kind, extra }) {
    const shape = this.ctx.model.addPoint({ x, y }, name, kind);
    this._stamp(shape, { name: shape.name, kind: shape.kind }, extra, 'extra'); // explicit name/kind win over extras
    return this._record('point', shape);
  }

  /**
   * A decor object (a billboard prop). The `type` was checked against the registry by the op (OpContext.resolveDecorType); `passable` / `shootThrough` are
   * written only when they differ from the default of the type (`typeDefaults`), because the key itself means "override" in the map file.
   * @param {{ type: string, x: number, y: number, color?: string, scale?: number, flip?: boolean, name?: string, passable?: boolean, shootThrough?: boolean, typeDefaults?: { passable: boolean, shootThrough: boolean }, extra?: object }} spec
   * @returns {object} the decor object
   */
  decor({ type, x, y, color, scale, flip, name, passable, shootThrough, typeDefaults, extra }) {
    const differs = (flag, value) => (typeof value === 'boolean' && value !== typeDefaults?.[flag] ? { [flag]: value } : {});
    const shape = this.ctx.model.addDecor(type, { x, y }, { color: decorColor(color), scale, flip, name, ...differs('passable', passable), ...differs('shootThrough', shootThrough) });
    this._stamp(shape, {}, extra, 'extra');
    return this._record('decor', shape);
  }

  /**
   * A road: MapModel.addRoad (stores the rounded centre line and the strip), then the over-dense default strip
   * (Clipper's default arc tolerance emits ~160 vertices for a 3-point road) is replaced by a thin one.
   * A road is a ground colour zone: a strip and a colour.
   * @param {{ path: {x:number,y:number}[], width: number, color?: string, name?: string, thin?: number, extra?: object }} spec
   */
  road({ path, width, color, name, thin = 1.5, extra, feather, edge, height, zoneOrder = ROAD_ZONE_ORDER }) {
    const ctx = this.ctx;
    const shape = ctx.model.addRoad(path, width, color);
    shape.road.path = dedupePath(shape.road.path);
    if (shape.road.path.length < 2) ctx.fail(OPS_CODES.E_PARAM, 'path: the road needs at least 2 distinct points after rounding to whole numbers');
    const strips = strokePath(shape.road.path, shape.road.width, { cap: 'round', join: 'round', arcTolerance: 0.5 }).sort((a, b) => area(b.points) - area(a.points));
    const source = strips.length > 0 ? strips[0].points : shape.points;
    const rings = roundAndRepair(thin > 0 ? simplifyRing(source, thin) : source).sort((a, b) => area(b) - area(a));
    if (rings.length === 0) ctx.fail(OPS_CODES.E_EMPTY_GEOMETRY, 'path: the road strip is empty', { hint: 'check the path and the width' });
    shape.points = rings[0];
    this._stamp(shape, { name, color, ...this._groundEdge({ feather, edge, height, zoneOrder }, 'road') }, extra, 'extra', { ground: true });
    return this._record('road', shape);
  }

  // ---- regions ------------------------------------------------------------------------------------------------

  /**
   * Region -> hole-free integer clockwise rings, honouring the territory policy 'clip' of `kind`.
   * @param {import('../geom/poly.js').ExPolygon[]} region
   * @param {{ holes?: 'split'|'error', rel: string, what?: string, kind: string }} opts `kind` is the shape kind that will be made (its policy decides about clipping); `what` names it in the hole error
   * @returns {import('../geom/poly.js').Point[][]} [] when nothing remains (fully clipped away)
   */
  rings(region, { holes = 'split', rel, what = 'shape', kind }) {
    const ctx = this.ctx;
    let regions = region;
    if (ctx.policyFor(kind) === 'clip' && ctx.territory) {
      const clipped = ctx.territory.clipRegions(regions);
      if (clipped.length === 0) {
        this.clippedAway += 1;
        return [];
      }
      regions = clipped;
    }
    const out = [];
    for (const ex of regions) {
      let pieces = [ex];
      if (ex.holes.length > 0) {
        if (holes === 'error') ctx.fail(OPS_CODES.E_HOLES, `${rel}: the shape has ${ex.holes.length} hole(s) and a ${what} is a single ring (no holes)`, { hint: 'use a shape without holes (e.g. layer two shapes, or subtract with a boolean cut through the ring)' });
        pieces = splitHoles(ex);
        this.holesSplit += pieces.length;
      }
      for (const piece of pieces) {
        const report = {};
        const rings = roundAndRepair(piece.points, report);
        if (rings.length !== 1) this.repaired += 1;
        if (report.lostArea !== undefined) {
          this.lostRings += 1;
          this.lostArea += report.lostArea;
        }
        out.push(...rings);
      }
    }
    return out;
  }

  /**
   * Obstacle polygons or colour zones from a region (one shape per ring).
   * @param {import('../geom/poly.js').ExPolygon[]} region
   * @param {{ as: 'polygon'|'colorZone', name?: string, color?: string, kind?: string, extra?: object, flags?: object, holes?: 'split'|'error', rel: string, feather?: number, edge?: number, height?: number, zoneOrder?: number }} spec
   *   `flags`: obstacle flags (polygon only); `feather` / `edge`: the optional watercolour-edge tuning, `height` / `zoneOrder`: the optional relief and paint-order tie-breaker (stored as `order`) (colorZone only)
   * @returns {object[]} the created shapes (possibly none when clipped away entirely)
   */
  polygons(region, { as, name, color, kind, extra, flags, holes = 'split', rel, feather, edge, height, zoneOrder }) {
    const ctx = this.ctx;
    const rings = this.rings(region, { holes, rel, kind: as });
    const made = [];
    for (const points of rings) {
      let shape;
      if (as === 'colorZone') {
        shape = ctx.model.addColorZone(points, color);
        this._stamp(shape, { name, color, ...this._groundEdge({ feather, edge, height, zoneOrder }, rel) }, extra, 'extra', { ground: true });
      } else {
        shape = ctx.model.addPolygon(points);
        this._stamp(shape, { name, color, kind, ...flags }, extra, 'extra');
      }
      made.push(this._record(as, shape));
    }
    return made;
  }

  /**
   * A zone from a region: exactly one hole-free ring.
   * @param {import('../geom/poly.js').ExPolygon[]} region
   * @param {{ name: string, kind: string, color?: string, extra?: object, rel: string }} spec
   * @returns {object|null} the zone, or null when it was clipped away entirely
   */
  zone(region, { name, kind, color, extra, rel }) {
    const ctx = this.ctx;
    const rings = this.rings(region, { holes: 'error', rel, what: 'zone', kind: 'zone' });
    if (rings.length === 0) {
      if (this.clippedAway > 0) return null;
      ctx.fail(OPS_CODES.E_EMPTY_GEOMETRY, `${rel}: the zone shape is empty`);
    }
    if (rings.length > 1) {
      ctx.fail(OPS_CODES.E_ZONE_PIECES, `${rel}: the zone shape resolves to ${rings.length} separate pieces and a zone is one polygon`, { hint: 'make the shape one connected area, or create one zone per piece' });
    }
    const shape = ctx.model.addZone(rings[0], name, kind, color);
    this._stamp(shape, { name: shape.name, kind: shape.kind, color: shape.color }, extra, 'extra'); // explicit fields win over extras
    return this._record('zone', shape);
  }

  /**
   * Adopts an already built raw shape (a clone) into the map and records it as created. The shape must carry a
   * fresh id and no groupId.
   * @param {import('../doc/shapes.js').ShapeKind} kind
   * @param {object} raw
   */
  adopt(kind, raw) {
    this.ctx.model[KIND_TO_ARRAY[kind]].push(raw);
    return this._record(kind, raw);
  }
}
