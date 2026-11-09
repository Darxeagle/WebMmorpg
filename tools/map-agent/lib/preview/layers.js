// The layers of a preview, one function per layer, drawn bottom to top by renderMapView (see presets.js for the
// order and what each shows). Every function draws onto `rc.cv` inside the map window (the clip is the inner
// rectangle) and may append diagnostics, legend rows and stats to the render context `rc`.
//
// Base = "what the player sees": colorZones in painter order (opaque), obstacles, the client clear colour where
// nothing is painted. Everything else is a design overlay in colours that never occur as ground.
//
// Ground reference client: Godot. A ground polygon it cannot triangulate is hatched and flagged (PRV-102).

import { diag, asciiSafe } from '../kernel/diagnostics.js';
import { iterShapes, shapesById, isInvisible, isDrawnOnly, isVisualCut } from '../doc/shapes.js';
import { bakeByColor } from '../compile/bakeByColor.js';
import { buildOutputsCached, peekBuilt } from '../compile/compileWorking.js';
import { shapesOutside } from '../territory/coverage.js';
import { compileVegetationKind, polygonsOfKind, carriesKindFlags, VEGETATION_KINDS, FOREST_KIND, BUSHES_KIND } from '../bridge/editorBridge.js';
import { approximateCrowns, CROWN_STYLES } from './vegetationCrowns.js';
import { registryForModel } from '../decor/registry.js';
import { clipSegment } from '../render/raster.js';
import { parseColor, toHex, mixColors } from '../kernel/color.js';
import { textWidth } from '../render/font5x7.js';
import { analyzeGround } from './fidelity.js';
import { checkBakedStale } from '../compile/stale.js';
import { gridLines, niceStep } from './viewport.js';
import { polygonLabelAnchor, wantsLookLabels } from './labels.js';
import { drawOrder, buildLookModel } from '../doc/lookModel.js';
import { safeShapeBounds, resolveRefs } from './window.js';
import { diffEntries } from './diff.js';
import { area, exPolygonArea, ringsOf } from '../geom/poly.js';
import { paintHeat, assertTravelField } from './heat.js';
import {
  CLIENT_CLEAR, DEFAULT_OBSTACLE, BAD_COLOUR, WALKABLE, UNPAINTED, SKIPPED, HIGHLIGHT, TERRITORY_LINE, ROAD_LINE, OUTLINE_RAW, BARRIER, OUTSIDE_DIM, ALPHA, DECOR_SOLID, DECOR_SHOT, DECOR_SOFT,
  LOOK_TONES, HOLE_FLOOR_PIT, HOLE_FLOOR_RAISED, LOOK_INK, SHADOW_SHIFT_PER_CM, SHADOW_ALPHA, MISMATCH, FOREST_LINE, FOREST_FLOOR_KEEP, BUSHES_LINE, BUSHES_FLOOR_LIGHTEN, BUSHES_FLOOR_ALPHA, DIFF_ADDED, DIFF_REMOVED, DIFF_CHANGED, ISSUE_COLOURS, GUTTER_TEXT, kindColor, pointStyle, heatColor, edgeOf, UNREACHABLE,
} from './palette.js';
import './codes.js';

/** Largest number of diagnostics per code that one render emits (the rest are summarised in the last message). */
const MAX_DIAGS_PER_CODE = 12;
/** Largest number of numbered issue / diff badges drawn. */
const MAX_BADGES = 60;

function boundsOfPoints(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return minX <= maxX ? { minX, minY, maxX, maxY } : null;
}

const centreOf = (b) => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
/** 'colorZone "Grass" (id)' or 'colorZone id' for an unnamed shape. */
export const nameOf = (shape) => (shape.name !== '' ? `${shape.kind} "${shape.name}" (${shape.id})` : `${shape.kind} ${shape.id}`);
const fmt = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/**
 * Everything the layer functions share.
 */
export class RenderContext {
  /**
   * @param {{ cv: import('../render/raster.js').Canvas, vp: import('./viewport.js').Viewport, model: any, territory: import('../territory/Territory.js').Territory, opts: any, layers: Set<string> }} init
   */
  constructor({ cv, vp, model, territory, opts, layers }) {
    this.cv = cv;
    this.vp = vp;
    this.model = model;
    this.territory = territory;
    this.opts = opts;
    this.layers = layers;
    this.inner = vp.innerRect;
    /** @type {import('../kernel/diagnostics.js').Diagnostic[]} */
    this.diagnostics = [];
    /** @type {{ kind: string, swatch: number[]|null, label: string, ramp?: boolean }[]} */
    this.legend = [];
    /** facts that end up in the sidecar */
    this.facts = {};
    // a map with decor needs the decor registry (opts.decorRegistry: a registry, a file or nothing = the default place): its decor shapes then carry their footprints
    const { registry, error } = registryForModel(model, opts.decorRegistry);
    /** @type {import('../decor/registry.js').DecorRegistry|null} */
    this.decorRegistry = registry;
    this.decorError = error;
    this.shapes = [...iterShapes(model, registry?.decorTypes)];
    this.shapeById = shapesById(this.shapes);
    this.ground = analyzeGround(model);
    /** marker numbers: points first, then zones, 1-based, stable for one map state */
    this.markerNumber = new Map();
    let n = 0;
    for (const s of this.shapes) if (s.kind === 'point') this.markerNumber.set(s, ++n);
    for (const s of this.shapes) if (s.kind === 'zone') this.markerNumber.set(s, ++n);
    this._built = undefined;
    this._baked = undefined;
    this._vegetation = new Map();
    this._look = undefined;
    /** height / depth labels the look layer wants (renderMapView places them after the point labels) */
    this.lookLabels = [];
    this._colours = new Map();
    this._diagCount = new Map();
  }

  has(layer) {
    return this.layers.has(layer);
  }

  px(points) {
    return this.vp.px(points);
  }

  inView(bounds) {
    return bounds ? this.vp.intersects(bounds) : false;
  }

  /** Adds a PRV diagnostic (at most MAX_DIAGS_PER_CODE per code). */
  warn(code, message, extra = {}) {
    const count = (this._diagCount.get(code) ?? 0) + 1;
    this._diagCount.set(code, count);
    if (count > MAX_DIAGS_PER_CODE) {
      if (count === MAX_DIAGS_PER_CODE + 1) this.diagnostics.push(diag(code, `... and more findings with code ${code} (not listed)`, { level: 'info', where: { kind: 'map' } }));
      return;
    }
    this.diagnostics.push(diag(code, asciiSafe(message), extra));
  }

  addLegend(row) {
    if (!this.legend.some((r) => r.kind === row.kind && r.label === row.label)) this.legend.push(row);
  }

  /** The fresh compile of the model (null when it fails; the navmesh and baked set then fall back). */
  built() {
    if (this._built === undefined) {
      try {
        this._built = buildOutputsCached(this.model, this.territory.polygons, this.opts.decorRegistry); // (the command's registry: the navmesh must be the one compile makes)
      } catch (err) {
        this._built = null;
        this.facts.buildError = String(err?.message ?? err);
        this.warn('PRV-115', `preview-degraded: compiling the map for the navmesh failed (${this.facts.buildError}); the navmesh layer is unavailable and obstacles are baked directly`, { where: { kind: 'map' } });
      }
    }
    return this._built;
  }

  /**
   * The obstacles as the raw shapes bake today (union per colour). Reads the shared bake when it exists or when the navmesh
   * is wanted anyway; otherwise it unions the obstacles per colour alone instead of baking the whole navmesh for them.
   */
  freshBaked() {
    if (this._baked === undefined) {
      const known = this._built ?? peekBuilt(this.model, this.territory.polygons, this.opts.decorRegistry) ?? (this.layers.has('navmesh') ? this.built() : null);
      this._baked = known?.baked ?? bakeByColor(this.model);
    }
    return this._baked;
  }

  /**
   * The pieces of one vegetation kind as the compile writes them to the client file (`forests` / `bushes`: the visible polygons of the kind merged, holes filled): [] for a map without
   * any. It runs the compile's own function on the model instead of baking the whole map, so a preview of a map with forests or bushes does not need the navmesh.
   * @param {string} kind a VEGETATION_KINDS label ("Forest", "Bushes")
   * @returns {{ points: {x:number,y:number}[], color: string }[]}
   */
  vegetation(kind) {
    let pieces = this._vegetation.get(kind);
    if (pieces === undefined) {
      try {
        pieces = compileVegetationKind(this.model, kind);
      } catch (err) {
        pieces = [];
        this.warn('PRV-115', `preview-degraded: merging the ${VEGETATION_KINDS[kind]?.word ?? kind} polygons failed (${String(err?.message ?? err)}); that part of the forest layer is empty`, { where: { kind: 'map' } });
      }
      this._vegetation.set(kind, pieces);
    }
    return pieces;
  }

  /** The drawn masses, floors, holes and the drawn-versus-collision mismatch of the map (doc/lookModel.js), computed once. */
  lookModel() {
    this._look ??= buildLookModel(this.shapes);
    return this._look;
  }

  /** Parses a colour string; unparsable colours are drawn grey with a PRV-109 warning (once per string). */
  colour(text, shape) {
    const key = String(text);
    if (this._colours.has(key)) return this._colours.get(key);
    let c = parseColor(text);
    if (!c) {
      c = [...BAD_COLOUR];
      this.warn('PRV-109', `colour ${JSON.stringify(key)} of ${shape?.kind ?? 'shape'} "${shape?.name ?? ''}" cannot be parsed; drawn grey`, {
        where: shape ? { kind: shape.kind, id: shape.id, name: shape.name } : { kind: 'map' },
        hint: 'use #rrggbb',
      });
    }
    this._colours.set(key, c);
    return c;
  }
}

// ---- ground ------------------------------------------------------------------------------------------

export function drawBackground(rc) {
  const { cv, inner } = rc;
  cv.fillRect(inner.x, inner.y, inner.w, inner.h, CLIENT_CLEAR);
}

/** A zone's `circles` field (a flat list x, y, r ...), as the client draws it. */
const isCircleList = (c) => Array.isArray(c) && c.length >= 3 && c.length % 3 === 0;
/** Fills the circles of a zone (each as a 20-gon in pixels; the ones outside the view are skipped). */
function drawCircles(rc, circles, colour) {
  const { cv } = rc;
  for (let i = 0; i < circles.length; i += 3) {
    const [x, y, r] = [circles[i], circles[i + 1], circles[i + 2]];
    if (!rc.inView({ minX: x - r, minY: y - r, maxX: x + r, maxY: y + r })) continue;
    const ring = Array.from({ length: 20 }, (_, j) => rc.px([{ x: x + r * Math.cos((j / 20) * 2 * Math.PI), y: y + r * Math.sin((j / 20) * 2 * Math.PI) }])[0]);
    cv.fillRings([ring], colour);
  }
}

/** Ground: colorZones and roads in paint order (height, then order, then array position; rc.ground is sorted by analyzeGround); polygons the Godot client skips are hatched. */
export function drawGround(rc) {
  const { cv } = rc;
  let drawn = 0;
  const skipped = [];
  for (const e of rc.ground) {
    if (e.problem) {
      const c = e.bounds ? centreOf(e.bounds) : { x: 0, y: 0 };
      skipped.push({ id: e.shape.id, name: e.shape.name, kind: e.shape.kind, problem: e.problem, world: { x: Math.round(c.x), y: Math.round(c.y) } });
      rc.warn('PRV-102', `${nameOf(e.shape)} is not fillable (${e.problem}): the Godot client will not draw it`, {
        where: { kind: e.shape.kind, id: e.shape.id, name: e.shape.name, x: Math.round(c.x), y: Math.round(c.y) },
        hint: 'fix its outline (no crossing edges, 3+ vertices, non-zero area); it is drawn hatched here',
      });
    }
    if (!rc.inView(e.bounds)) continue;
    const colour = rc.colour(e.shape.raw.color ?? '', e.shape);
    const rings = [rc.px(e.shape.polygon)];
    if (e.problem) {
      cv.hatchRings(rings, colour, { alpha: 0.9, spacing: 6, thickness: 2 });
      cv.strokeRings(rings, { width: 1.5, color: SKIPPED, alpha: 0.95, dash: [6, 4] });
    } else if (isCircleList(e.shape.raw.circles)) {
      drawCircles(rc, e.shape.raw.circles, colour);       // a zone with circle primitives: its circles, not the fallback outline
    } else {
      cv.fillRings(rings, colour);
    }
    drawn++;
  }
  rc.facts.ground = { drawn, total: rc.ground.length };
  rc.facts.skippedPolygons = skipped;
  if (skipped.length > 0) rc.addLegend({ kind: 'hatch', swatch: [...SKIPPED], label: 'red dashed + hatch: ground polygon the game will NOT draw' });
  return `${drawn} ground polygon(s)`;
}

/** Magenta hatch where the territory has no ground painted (it shows the client clear colour in the game). */
export function drawUnpainted(rc) {
  const { cv, inner } = rc;
  const w = cv.width;
  const terr = cv.coverage(rc.territory.polygons.map((p) => rc.px(p)), 'nonzero');
  const paint = new Uint8Array(cv.width * cv.height);
  for (const e of rc.ground) {
    if (e.problem || !rc.inView(e.bounds)) continue;
    cv.coverage([rc.px(e.shape.polygon)], 'nonzero', paint, 'add');
  }
  let inside = 0;
  let bare = 0;
  const { x0, y0, x1, y1 } = cv.clipRect;
  for (let y = Math.max(y0, inner.y); y < Math.min(y1, inner.y + inner.h); y++) {
    for (let x = Math.max(x0, inner.x); x < Math.min(x1, inner.x + inner.w); x++) {
      const i = y * w + x;
      const t = terr[i];
      if (t > 127) inside++;
      const u = t - paint[i];
      if (u <= 12) continue;
      if (u > 127) bare++;
      if ((((x - y) % 6) + 6) % 6 < 2) cv.setPixel(x, y, UNPAINTED, ALPHA.unpainted * (u / 255)); // the other diagonal than skipped ground
    }
  }
  const pct = inside > 0 ? Math.round((1000 * bare) / inside) / 10 : 0;
  rc.facts.unpainted = { pctOfVisibleTerritory: pct };
  if (bare > 0) rc.addLegend({ kind: 'hatch', swatch: [...UNPAINTED], label: 'magenta hatch: territory with no ground painted (game shows its clear colour)' });
  return `${pct}% of the visible territory has no ground`;
}

// ---- obstacles -----------------------------------------------------------------------------------------

function fillBakedList(rc, list, { edge, colourOverride }) {
  const { cv } = rc;
  let n = 0;
  for (const b of list) {
    const points = b.points ?? [];
    const bounds = boundsOfPoints(points);
    if (!bounds || !rc.inView(bounds)) continue;
    const colour = colourOverride ?? parseColor(b.color) ?? DEFAULT_OBSTACLE;
    const rings = [rc.px(points), ...(b.holes ?? []).map((h) => rc.px(h))];
    cv.fillRings(rings, colour, { rule: 'evenodd' });
    if (edge) cv.strokeRings(rings, { width: 1, color: edgeOf(colour), alpha: 0.9 });
    n++;
  }
  return n;
}

/**
 * Obstacles. 'raw' (default): the union of the raw obstacle shapes per colour = every visible obstacle, whatever its flags (the barriers layer marks the ones you can walk or shoot through). 'client': the saved
 * bakedObstacles as the clients draw them (when the map has none the clients fall back to the raw polygons in the
 * default brown). 'both': the client look with the raw union outlined. Also checks for stale baked obstacles.
 */
export function drawObstacles(rc) {
  const mode = rc.opts.obstacles ?? 'raw';
  const fresh = rc.freshBaked();
  const saved = Array.isArray(rc.model.bakedObstacles) ? rc.model.bakedObstacles : [];
  const stale = checkBakedStale(rc.model, fresh);
  let drawnFrom;
  let n;
  if (mode === 'raw') {
    n = fillBakedList(rc, fresh, { edge: true });
    drawnFrom = 'fresh-union';
  } else {
    if (saved.length > 0) {
      n = fillBakedList(rc, saved, { edge: false });
      drawnFrom = 'saved-baked';
    } else {
      n = fillBakedList(rc, fresh, { edge: false, colourOverride: DEFAULT_OBSTACLE });
      drawnFrom = 'raw-fallback';
    }
    if (mode === 'both') {
      for (const b of fresh) {
        const rings = [rc.px(b.points), ...(b.holes ?? []).map((h) => rc.px(h))];
        rc.cv.strokeRings(rings, { width: 1, color: OUTLINE_RAW, alpha: 0.95 });
      }
    }
  }
  rc.facts.obstacles = { mode, drawnFrom, drawnPolygons: n, savedBaked: stale.saved, rawUnion: stale.fresh, stale: stale.stale, staleReason: stale.reason };
  // The saved bake only matters to a picture that DRAWS it (client look): the default raw picture shows what blocks, which a stale
  // bake does not change. The fact stays in the sidecar / text summary; the warning is for the client look.
  if (stale.stale && mode !== 'raw') {
    const why = {
      'none-saved': `bakedObstacles is empty (not compiled yet): the clients will draw the raw obstacles in the default brown, authored colours are lost`,
      'obstacles-removed': `bakedObstacles still holds ${stale.saved.polygons} polygon(s) but the raw obstacles are gone: the clients still draw the old walls`,
      differs: `bakedObstacles (${stale.saved.polygons} polygons, ${fmt(stale.saved.area)} u2) differ from the raw obstacle union (${stale.fresh.polygons} polygons, ${fmt(stale.fresh.area)} u2): the clients draw the saved ones`,
    }[stale.reason];
    rc.warn('PRV-101', `baked-stale: ${why}`, { where: { kind: 'map' }, hint: 'run compile to refresh them' });
  }
  if (mode === 'raw') rc.addLegend({ kind: 'fill', swatch: [...DEFAULT_OBSTACLE], label: 'obstacles (raw union, as drawn; forests and bushes: own layer)' });
  else rc.addLegend({ kind: 'fill', swatch: [...DEFAULT_OBSTACLE], label: drawnFrom === 'saved-baked' ? 'obstacles (client look: saved bakedObstacles)' : 'obstacles (client look: raw fallback, default brown)' });
  if (mode === 'both') rc.addLegend({ kind: 'line', swatch: [...OUTLINE_RAW], label: 'outline: raw obstacle union' });
  return `${n} polygon(s), ${mode}${stale.stale ? ', STALE baked' : ''}`;
}

/**
 * How each vegetation kind (the rows of the editor core table VEGETATION_KINDS, keyed by label) looks in the preview: the tint under the plants, the outline, the shade of the
 * discs (lit = base brightness, spread = how much the per-disc tone varies it, shadow = the drop shadow offset in radii), the legend row.
 *   - Forest: a DARK floor (the forest colour at half strength), light green outline, big crowns; it blocks.
 *   - Bushes: a LIGHT translucent tint (the bush colour lightened, the ground shows through: a thicket is walkable), pale outline, small discs.
 */
const VEGETATION_LOOK = Object.freeze({
  [FOREST_KIND]: Object.freeze({
    line: FOREST_LINE,
    floor: (colour) => mixColors(colour, [0, 0, 0], 1 - FOREST_FLOOR_KEEP),
    floorAlpha: 1,
    inner: Object.freeze({ lit: 1.35, spread: 0.4, shadow: 0.25 }),
    edge: Object.freeze({ lit: 1.9, spread: 0.5, shadow: 0.2 }),
    legend: 'forest: blocks walking and shots (crowns are approximate)',
    noun: 'forest piece(s)',
  }),
  [BUSHES_KIND]: Object.freeze({
    line: BUSHES_LINE,
    floor: (colour) => mixColors(colour, [255, 255, 255], BUSHES_FLOOR_LIGHTEN),
    floorAlpha: BUSHES_FLOOR_ALPHA,
    inner: Object.freeze({ lit: 1.1, spread: 0.35, shadow: 0.2 }),
    edge: Object.freeze({ lit: 1.3, spread: 0.4, shadow: 0.15 }),
    legend: 'bushes: walk and shoot through (discs are approximate)',
    noun: 'bushes piece(s)',
  }),
});
for (const kind of Object.keys(VEGETATION_KINDS)) {
  if (!VEGETATION_LOOK[kind]) throw new Error(`preview: the vegetation kind "${kind}" has no look in layers.js`);
}

/**
 * Vegetation (obstacle polygons of kind Forest or Bushes): the merged pieces the compile writes to the client file as `forests` and `bushes` (rc.vegetation(kind): the visible ones
 * united, holes filled). Neither is drawn by the obstacles layer (they are no walls); here each kind is a tint of its colour (dark for a forest, light and translucent for walkable bushes),
 * an outline, and discs on a simple grid. THE DISCS ARE AN APPROXIMATION: the game client draws a forest as one calm wash with an outline and a shadow and bushes as their ground patch (the tools never place plants), the discs only show where a polygon has
 * body and how it reads at this scale. Bushes are drawn after (over) forests. An invisible polygon is not in the client file, so it is not drawn here (the barriers layer outlines it).
 * The sidecar gets one block per kind that has a piece (`forest`, `bushes`: rc.facts[word]).
 */
export function drawVegetation(rc) {
  const { cv } = rc;
  const world = rc.vp.worldBBox;
  const scale = rc.vp.scale;
  const noted = []; // the notes of the kinds that have a piece
  let empty = null; // the note of the first kind, said when no kind has a piece
  for (const row of Object.values(VEGETATION_KINDS)) {
    const look = VEGETATION_LOOK[row.kind];
    const style = CROWN_STYLES[row.kind];
    const pieces = rc.vegetation(row.kind);
    const polygons = polygonsOfKind(rc.model, row).length;
    const items = [];
    let inView = 0;
    let crowns = 0;
    let total = 0;
    let firstFloor = null;
    pieces.forEach((piece, i) => {
      const bounds = boundsOfPoints(piece.points);
      const size = area(piece.points);
      total += size;
      const drawn = bounds !== null && rc.inView(bounds);
      if (drawn) inView++;
      if (items.length < 40) {
        const bbox = bounds ? { minX: Math.round(bounds.minX), minY: Math.round(bounds.minY), maxX: Math.round(bounds.maxX), maxY: Math.round(bounds.maxY) } : null;
        items.push({ n: i + 1, color: piece.color, areaUnits2: Math.round(size), vertices: piece.points.length, bbox, inView: drawn });
      }
      const colour = rc.colour(piece.color, { kind: row.word, name: '', id: `${row.word} ${i + 1}` });
      const floor = look.floor(colour);
      firstFloor ??= floor;
      if (!drawn) return;
      const ringPx = rc.px(piece.points);
      cv.fillRings([ringPx], floor, { alpha: look.floorAlpha });
      const set = approximateCrowns(piece.points, world, style);
      // discs are the colour brightened (a lit canopy), the edge row brighter than the inside, each by its own stable tone
      const paint = (list, shade) => {
        for (const c of list) {
          const p = rc.vp.toPx(c);
          const r = c.r * scale;
          if (r < 0.7) continue;
          cv.fillCircle(p.x, p.y + shade.shadow * r, r, [0, 0, 0], 0.3);
          const lit = shade.lit + shade.spread * c.tone;
          cv.fillCircle(p.x, p.y, r, colour.map((v) => Math.min(255, Math.round(v * lit))));
          crowns++;
        }
      };
      paint(set.inner, look.inner);
      paint(set.edge, look.edge);
      cv.strokeRings([ringPx], { width: 1, color: look.line, alpha: 0.85 });
    });
    rc.facts[row.word] = { pieces: pieces.length, polygons, areaUnits2: Math.round(total), inView, crownsDrawn: crowns, approximation: true, items };
    if (firstFloor) rc.addLegend({ kind: 'fill', swatch: [...firstFloor], label: look.legend });
    const note = `${inView} of ${pieces.length} ${look.noun} in view (from ${polygons} polygon(s)), ${crowns} approximate ${row.kind === FOREST_KIND ? 'crown(s)' : 'disc(s)'}`;
    if (pieces.length > 0) noted.push(note);
    else empty ??= note;
  }
  return noted.length > 0 ? noted.join('; ') : empty;
}

// ---- the schematic parchment look -------------------------------------------------------------------------

/** Dashes of a hole outline in pixels. */
const HOLE_DASH = [5, 3];

const translate = (ring, d) => ring.map((p) => ({ x: p.x + d, y: p.y + d }));

/** The fill colour of an entry: its authored colour, else the client tone of its kind class; a hole floor with neither takes the client's pit / raised floor, or null (an opening to the ground). */
function lookFill(rc, e) {
  if (e.color !== null) return rc.colour(e.color, { kind: e.kind, name: e.name, id: e.id });
  if (e.type === 'hole') return e.level < 0 ? HOLE_FLOOR_PIT : e.level > 0 ? HOLE_FLOOR_RAISED : null;
  return LOOK_TONES[e.cls] ?? LOOK_TONES.building;
}

/**
 * The schematic parchment look, seen from straight above: the drawn masses in height order (taller on top; at one height the painter order), each with a soft shadow (its outline
 * shifted south-east, +x +y, by 0.05 x heightCm world units, black at alpha 0.25), the authored colour as fill (the client tone of its kind when none) and an ink edge. Holes cut
 * every mass taller than their floor level out (the client's rule), their floor is filled with their colour (a pit or a raised floor without one takes the client's tone, a hole
 * at ground level without one is an opening and is not filled) and their outline is dashed on top, so every hole stays visible. Labels "h450" (height) on masses and "d-100"
 * (floor depth) on holes are queued in rc.lookLabels when few objects are in view (or with --labels names); renderMapView places them after the point labels.
 * It is a SCHEMATIC: no wobble, no wash edge, no paper; `--look parchment` renders the real client.
 */
export function drawLook(rc) {
  const { cv } = rc;
  const model = rc.lookModel();
  const scale = rc.vp.scale;
  const visible = [];
  for (const e of drawOrder(model)) {
    const reach = e.type === 'mass' ? e.level * SHADOW_SHIFT_PER_CM : 0; // (the shadow reaches this far south-east)
    if (rc.inView({ minX: e.bounds.minX, minY: e.bounds.minY, maxX: e.bounds.maxX + reach, maxY: e.bounds.maxY + reach })) visible.push(e);
  }
  let masses = 0;
  let holes = 0;
  const tones = new Map();
  for (const e of visible) {
    const fill = lookFill(rc, e);
    if (e.type === 'floor') {
      const rings = [rc.px(e.ring)];
      cv.fillRings(rings, fill);
      cv.strokeRings(rings, { width: 1, color: edgeOf(fill), alpha: 0.7 });
      continue;
    }
    if (e.type === 'hole') {
      holes++;
      if (fill) cv.fillRings([rc.px(e.ring)], fill);
      continue;
    }
    masses++;
    if (!tones.has(e.cls)) tones.set(e.cls, fill);
    const d = e.level * SHADOW_SHIFT_PER_CM;
    for (const ex of e.cut) {
      cv.fillRings(ringsOf([ex]).map((r) => rc.px(translate(r, d))), [0, 0, 0], { alpha: SHADOW_ALPHA, rule: 'evenodd' });
    }
    const edge = edgeOf(fill);
    for (const ex of e.cut) {
      const rings = ringsOf([ex]).map((r) => rc.px(r));
      cv.fillRings(rings, fill, { rule: 'evenodd' });
      cv.strokeRings(rings, { width: 1.5, color: edge, alpha: 0.95 });
    }
  }
  // the hole outlines on top: a light underline so the dashes read on dark masses too, then the ink
  for (const e of visible) {
    if (e.type !== 'hole') continue;
    const ring = rc.px(e.ring);
    cv.strokeRings([ring], { width: 3, color: [255, 244, 200], alpha: 0.45 });
    cv.strokeRings([ring], { width: 1.5, color: LOOK_INK, alpha: 0.95, dash: HOLE_DASH });
  }

  // labels: queued, placed later by renderMapView (after the point labels)
  const wanted = wantsLookLabels(rc.opts.labels ?? 'auto', masses + holes);
  rc.lookLabels = [];
  if (wanted) {
    const win = rc.vp.worldBBox;
    const queue = (text, polygon, cutOut = []) => {
      const anchor = polygonLabelAnchor(polygon, win, { centred: true, holes: cutOut });
      const b = boundsOfPoints(polygon);
      if (!anchor || !b) return;
      rc.lookLabels.push({ text, px: rc.vp.toPx(anchor), w: (Math.min(b.maxX, win.maxX) - Math.max(b.minX, win.minX)) * scale, h: (Math.min(b.maxY, win.maxY) - Math.max(b.minY, win.minY)) * scale });
    };
    for (const e of visible) if (e.type === 'hole') queue(`d${e.level}`, e.ring);
    for (const e of [...visible].reverse()) {
      if (e.type !== 'mass' || e.cut.length === 0) continue;
      const biggest = e.cut.reduce((a, b) => (exPolygonArea(b) > exPolygonArea(a) ? b : a));
      queue(`h${e.level}`, biggest.points, biggest.holes);
    }
  }

  rc.facts.look = { ...model.facts, mapLook: typeof rc.model.look === 'string' ? rc.model.look : '', inView: { masses, holes }, labels: wanted ? 'queued' : 'none' };
  for (const cls of ['building', 'wall', 'rock', 'cliff']) {
    if (tones.has(cls)) rc.addLegend({ kind: 'fill', swatch: [...tones.get(cls)], label: `look: ${cls === 'wall' ? 'wall / fence' : cls} mass` });
  }
  if (masses > 0) rc.addLegend({ kind: 'line', swatch: [...LOOK_INK], label: 'look: h450 = height cm; shadow falls SE' });
  if (holes > 0) rc.addLegend({ kind: 'line', swatch: [...LOOK_INK], label: 'look: dashed = hole, d-100 = depth cm' });
  return `${masses} mass(es), ${holes} hole(s) in view, heights ${model.facts.heights.min === null ? 'none' : `${model.facts.heights.min}..${model.facts.heights.max} cm`}`;
}

/** Hatches (pink) where the drawn Building / Wall / Fence masses (minus their openings) and the collision of the same kinds differ; strips narrower than 24 units are ignored (doc/lookModel.js, geom/mismatch.js). */
export function drawLookDiff(rc) {
  const model = rc.lookModel();
  let inView = 0;
  for (const ex of model.mismatch) {
    const b = boundsOfPoints(ex.points);
    if (!b || !rc.inView(b)) continue;
    const rings = ringsOf([ex]).map((r) => rc.px(r));
    rc.cv.hatchRings(rings, MISMATCH, { alpha: 0.85, rule: 'evenodd', spacing: 5, thickness: 2, direction: 'up' });
    rc.cv.strokeRings(rings, { width: 1, color: MISMATCH, alpha: 0.9 });
    inView++;
  }
  rc.facts.lookdiff = { pieces: model.facts.mismatchPieces, areaUnits2: model.facts.mismatchArea, inView };
  if (model.facts.mismatchPieces > 0) rc.addLegend({ kind: 'hatch', swatch: [...MISMATCH], label: 'pink hatch: drawn and collision differ' });
  return `${model.facts.mismatchPieces} piece(s), ${fmt(model.facts.mismatchArea)} u2 (${inView} in view)`;
}

/** Dash patterns of the barriers layer [on, off] in pixels: thin short dashes for an invisible barrier, long dashes for a visible shoot-through obstacle (a fence), dots for a passable one. */
const BARRIER_DASH = [3, 3];
const SHOOT_DASH = [8, 4];
const PASS_DASH = [1, 4];

/**
 * Invisible obstacles (`invisible: true`): they block but the clients never draw them, so the player look (and the raw union above, which is built from
 * what is drawn) does not show them. This layer does, as a THIN DASHED OUTLINE in the barrier colour with NO fill: the ground under a barrier (the water paint
 * of a river) stays readable. A visible shoot-through obstacle (a fence: shots and sight pass, it still stops walking) gets long thicker dashes, so the two stay apart
 * (the default water barrier is both invisible and shoot-through: it reads as an invisible barrier). A visible PASSABLE obstacle (you can walk through it) is dotted.
 * One shape is drawn one way: invisible first, then shoot-through, then passable. Grids are drawn by their wall cells.
 */
export function drawBarriers(rc) {
  let invisible = 0;
  let shoot = 0;
  let passable = 0;
  for (const s of rc.shapes) {
    if (s.kind !== 'rect' && s.kind !== 'polygon' && s.kind !== 'grid') continue;
    const hidden = isInvisible(s.raw);
    const through = s.raw.shootThrough === true;
    const walk = s.raw.passable === true;
    if (!hidden && !through && !walk) continue;
    if (!hidden && rc.layers.has('look') && (isDrawnOnly(s.raw) || isVisualCut(s.raw))) continue; // a picture the look layer draws (a drawn-only roof, a hole): it blocks nothing, so it is no barrier
    if (!hidden && carriesKindFlags(s.raw)) continue; // a thicket with the flags its op stores: the forest layer draws it (a forest with flags is NOT by design: it is outlined here)
    if (hidden) invisible++;
    if (through) shoot++;
    if (walk) passable++;
    const bounds = safeShapeBounds(s);
    if (!rc.inView(bounds)) continue;
    const rings = (s.kind === 'grid' ? s.wallPolygons : [s.polygon]).map((ring) => rc.px(ring));
    if (hidden) rc.cv.strokeRings(rings, { width: 1, color: BARRIER, alpha: 0.95, dash: BARRIER_DASH });
    else if (through) rc.cv.strokeRings(rings, { width: 2, color: BARRIER, alpha: 0.95, dash: SHOOT_DASH });
    else rc.cv.strokeRings(rings, { width: 2, color: BARRIER, alpha: 0.95, dash: PASS_DASH });
  }
  rc.facts.barriers = { invisible, shootThrough: shoot, ...(passable > 0 ? { passable } : {}) };
  if (invisible > 0) rc.addLegend({ kind: 'line', swatch: [...BARRIER], label: 'cyan thin dashes: invisible barrier (stops walking, never drawn)' });
  if (shoot > 0) rc.addLegend({ kind: 'line', swatch: [...BARRIER], label: 'cyan long dashes: shoot-through (shots pass, still stops walking)' });
  if (passable > 0) rc.addLegend({ kind: 'line', swatch: [...BARRIER], label: 'cyan dots: passable (walk through, shots still stopped)' });
  return `${invisible} invisible, ${shoot} shoot-through${passable > 0 ? `, ${passable} passable` : ''}`;
}

/**
 * Decor props (billboard bushes, haystacks, signs ...): the FOOTPRINT outline of each, coloured by what the prop does to the player (DECOR_SOLID: stops walking and
 * shots; DECOR_SHOT, dashed: stops walking, shots pass; DECOR_SOFT, dashed: walk through; red: its type is not in the registry), a dot at the foot point in the
 * colour of the prop (its own colour, else the base colour of its type) and, when there is room (labels names, or auto with few props in view), the type id.
 * The outline is the polygon the compile turns into a hole in the navmesh and/or the sight layer: it is never filled like a wall.
 */
export function drawDecor(rc) {
  const { cv } = rc;
  const facts = { total: 0, solid: 0, shotsPass: 0, walkThrough: 0, unknownType: 0, inView: 0 };
  const visible = [];
  for (const s of rc.shapes) {
    if (s.kind !== 'decor') continue;
    facts.total++;
    const eff = s.effective;
    if (!eff) facts.unknownType++;
    else if (eff.passable) facts.walkThrough++;
    else if (eff.shootThrough) facts.shotsPass++;
    else facts.solid++;
    if (!Number.isFinite(s.point.x) || !Number.isFinite(s.point.y)) continue;
    const bounds = s.footprint ? boundsOfPoints(s.footprint) : { minX: s.point.x, minY: s.point.y, maxX: s.point.x, maxY: s.point.y };
    if (!rc.inView(bounds)) continue;
    visible.push(s);
  }
  facts.inView = visible.length;
  const outline = (s) => (!s.effective ? SKIPPED : s.effective.passable ? DECOR_SOFT : s.effective.shootThrough ? DECOR_SHOT : DECOR_SOLID);
  for (const s of visible) {
    if (!s.footprint) continue;
    const dash = !s.effective ? null : s.effective.passable ? [3, 3] : s.effective.shootThrough ? [8, 4] : null;
    cv.strokeRings([rc.px(s.footprint)], { width: 1, color: outline(s), alpha: 0.95, ...(dash ? { dash } : {}) });
  }
  const types = rc.decorRegistry?.decorTypes;
  const wantLabels = rc.opts.labels === 'names' || (rc.opts.labels === 'auto' && visible.length <= 16);
  for (const s of visible) {
    const type = types?.get(s.raw.type);
    const dot = type || s.raw.color ? rc.colour(s.raw.color ?? type.color, s) : BAD_COLOUR;
    const p = rc.vp.toPx(s.point);
    if (!rc.vp.contains(s.point)) continue;
    cv.fillCircle(p.x, p.y, 3.8, [0, 0, 0], 0.9);
    cv.fillCircle(p.x, p.y, 2.6, dot);
    if (wantLabels && typeof s.raw.type === 'string') cv.drawText(s.raw.type, Math.round(p.x + 6), Math.round(p.y - 4), [235, 235, 220]);
  }
  rc.facts.decor = facts;
  if (facts.total > 0 && !rc.decorRegistry && rc.decorError) {
    rc.warn('PRV-117', `decor-unchecked: ${facts.total} decor object(s), but the decor registry cannot be read (${rc.decorError.message}): they are drawn as dots without footprints`, { where: { kind: 'file', name: 'decor_registry.json' }, hint: 'the toolkit reads <shared dir>/decor_registry.json (version 1) or the file in env MAP_AGENT_DECOR' });
  }
  if (facts.solid > 0) rc.addLegend({ kind: 'line', swatch: [...DECOR_SOLID], label: 'orange outline: decor that stops walking and shots' });
  if (facts.shotsPass > 0) rc.addLegend({ kind: 'line', swatch: [...DECOR_SHOT], label: 'yellow dashes: decor that stops walking, shots pass' });
  if (facts.walkThrough > 0) rc.addLegend({ kind: 'line', swatch: [...DECOR_SOFT], label: 'mint dashes: decor you can walk through' });
  if (facts.unknownType > 0 && rc.decorRegistry) rc.addLegend({ kind: 'line', swatch: [...SKIPPED], label: 'red dot: decor whose type is not in the registry' });
  if (facts.total > 0) rc.addLegend({ kind: 'dot', swatch: [200, 200, 200], label: 'dot: decor foot point, in the colour of the prop' });
  return `${facts.inView} of ${facts.total} decor object(s) in view`;
}

/** Every raw obstacle rect/polygon outlined; grid footprints dashed. */
export function drawOutlines(rc) {
  let n = 0;
  for (const s of rc.shapes) {
    if (s.kind !== 'rect' && s.kind !== 'polygon' && s.kind !== 'grid') continue;
    const bounds = safeShapeBounds(s);
    if (!rc.inView(bounds)) continue;
    const ring = rc.px(s.polygon);
    if (s.kind === 'grid') rc.cv.strokeRings([ring], { width: 1, color: [255, 160, 100], alpha: 0.85, dash: [4, 3] });
    else rc.cv.strokeRings([ring], { width: 1, color: OUTLINE_RAW, alpha: 0.95 });
    n++;
  }
  if (n > 0) rc.addLegend({ kind: 'line', swatch: [...OUTLINE_RAW], label: 'thin red: each raw obstacle shape (grid footprints dashed orange)' });
  return `${n} outline(s)`;
}

// ---- territory, outside, navmesh, heat -----------------------------------------------------------------

/** Dims everything outside the territory and marks shapes that lie outside it. */
export function drawOutside(rc) {
  const { cv } = rc;
  const mask = cv.coverage(rc.territory.polygons.map((p) => rc.px(p)), 'nonzero');
  let anyOutside = false;
  const { x0, y0, x1, y1 } = cv.clipRect;
  for (let y = y0; y < y1 && !anyOutside; y++) for (let x = x0, i = y * cv.width + x0; x < x1; x++, i++) if (mask[i] < 255) { anyOutside = true; break; }
  if (anyOutside) {
    cv.dimOutsideMask(mask, OUTSIDE_DIM);
    rc.addLegend({ kind: 'dim', swatch: null, label: 'darkened: outside the territory' });
  }

  const cov = shapesOutside(rc.territory, rc.model);
  // ground paint (colour zones, roads) may overhang the territory edge, or even lie wholly beyond it (a rim of shade blobs): that is
  // normal and never marked or warned about; only gameplay shapes (points, zones, obstacles) count. The facts keep the numbers.
  const isGround = (e) => e.kind === 'colorZone' || e.kind === 'road';
  const groundOverhang = cov.partial.filter(isGround).length;
  const groundOutside = cov.outside.filter(isGround).length;
  cov.partial = cov.partial.filter((e) => !isGround(e));
  cov.outside = cov.outside.filter((e) => !isGround(e));
  const listed = [];
  const mark = (entry, colour) => {
    const shape = rc.shapeById.get(entry.id);
    const bounds = shape ? safeShapeBounds(shape) : null;
    if (!bounds) return;
    const c = centreOf(bounds);
    listed.push({ kind: entry.kind, id: entry.id, name: entry.name, insideFraction: entry.inside, world: { x: Math.round(c.x), y: Math.round(c.y) } });
    if (!rc.vp.contains(c)) return;
    const p = rc.vp.toPx(c);
    for (const [w, col, a] of [[3.5, [0, 0, 0], 0.6], [2, colour, 1]]) {
      cv.strokePath([{ x: p.x - 5, y: p.y - 5 }, { x: p.x + 5, y: p.y + 5 }], { width: w, color: col, alpha: a });
      cv.strokePath([{ x: p.x - 5, y: p.y + 5 }, { x: p.x + 5, y: p.y - 5 }], { width: w, color: col, alpha: a });
    }
  };
  for (const e of cov.outside) mark(e, [255, 70, 70]);
  for (const e of cov.partial) mark(e, [255, 170, 60]);
  rc.facts.outside = { outside: cov.outside.length, partial: cov.partial.length, groundOverhang, groundOutside, checked: cov.checked, listed: listed.slice(0, 40) };
  if (cov.outside.length + cov.partial.length > 0) {
    // ONE diagnostic for all of them: the worst place (completely outside first) and up to three more
    const all = [...cov.outside, ...cov.partial];
    const names = all.slice(0, 5).map((e) => `${e.kind} ${e.name !== '' ? `"${e.name}"` : e.id}`).join(', ');
    const whereOf = (e) => {
      const l = listed.find((x) => x.id === e.id);
      return { kind: e.kind, id: e.id, ...(e.name !== '' ? { name: e.name } : {}), ...(l ? { x: l.world.x, y: l.world.y } : {}) };
    };
    rc.warn('PRV-106', `outside-territory: ${cov.outside.length} shape(s) completely and ${cov.partial.length} partly outside the territory (marked with an X): ${names}${all.length > 5 ? ', ...' : ''}`, {
      where: { ...whereOf(all[0]) },
      hint: 'move or delete them, or change the territory (territory <map> set <spec>); ground paint over the edge is not counted',
      count: all.length,
      examples: all.slice(1, 4).map(whereOf),
    });
    rc.addLegend({ kind: 'line', swatch: [255, 70, 70], label: 'red X: shape completely outside the territory (orange X: partly)' });
  }
  return `${cov.outside.length} outside, ${cov.partial.length} partly outside`;
}

/** The walkable area: the territory inset by the padding minus the obstacles (the server's collision truth). */
export function drawNavmesh(rc) {
  const built = rc.built();
  if (!built) return 'unavailable (compile failed)';
  const coords = built.walkableEx;
  if (coords.length === 0) {
    rc.warn('PRV-107', 'navmesh-empty: the territory inset by the padding minus the obstacles leaves no walkable area', { where: { kind: 'territory' }, hint: 'check the territory size against navMeshPadding and look for obstacles that cover it' });
    return 'empty';
  }
  let n = 0;
  for (const ex of coords) {
    const rings = [ex.points, ...ex.holes];
    const bounds = boundsOfPoints(rings[0]);
    if (!bounds || !rc.inView(bounds)) continue;
    const px = rings.map((r) => rc.px(r));
    rc.cv.fillRings(px, WALKABLE, { alpha: ALPHA.navFill, rule: 'evenodd' });
    rc.cv.strokeRings(px, { width: 1, color: WALKABLE, alpha: ALPHA.navLine });
    n++;
  }
  rc.facts.navmesh = { polygons: coords.length, holes: built.stats.walkable.holes };
  rc.addLegend({ kind: 'fill', swatch: [...WALKABLE], label: 'green: walkable area (navmesh)' });
  return `${n}/${coords.length} polygon(s) in view`;
}

/** The travel-distance field from the validation track (see heat.js). */
export function drawHeat(rc) {
  const field = rc.opts.heat;
  if (!field) {
    rc.warn('PRV-103', `heat-unavailable: ${rc.opts.heatError ?? 'no travel field was supplied'}`, { where: { kind: 'map' }, hint: 'the heat layer needs a Spawn point or --heat-from x,y, and a map that compiles' });
    return 'unavailable';
  }
  let stats;
  try {
    assertTravelField(field);
    stats = paintHeat(rc.cv, rc.vp, field);
  } catch (err) {
    rc.warn('PRV-103', `heat-unavailable: ${err.message}`, { where: { kind: 'map' } });
    return 'unavailable';
  }
  rc.facts.heat = stats;
  rc.legend.push({ kind: 'ramp', swatch: null, ramp: true, label: `travel distance from ${stats.from ? `(${Math.round(stats.from.x)}, ${Math.round(stats.from.y)})` : 'the origin'}: 0 .. ${fmt(stats.maxDistUnits)} u (${stats.maxSeconds} s at ${stats.speedUnitsPerSec} u/s)` });
  if (stats.unreachableCells > 0) {
    rc.addLegend({ kind: 'hatch', swatch: [...UNREACHABLE], label: 'magenta checker: walkable but NOT reachable from the origin' });
    rc.warn('PRV-111', `heat-unreachable: ${fmt(stats.unreachableAreaUnits2)} u2 of walkable ground (${stats.unreachableCells} cells) cannot be reached from the heat origin`, { where: { kind: 'map', ...(stats.from ? { x: Math.round(stats.from.x), y: Math.round(stats.from.y) } : {}) } });
  }
  if (stats.from && rc.vp.contains(stats.from)) {
    const p = rc.vp.toPx(stats.from);
    rc.cv.strokeCircle(p.x, p.y, 8, { width: 3, color: [0, 0, 0], alpha: 0.7 });
    rc.cv.strokeCircle(p.x, p.y, 8, { width: 1.5, color: [255, 255, 255] });
  }
  return `max ${fmt(stats.maxDistUnits)} u`;
}

// ---- grid, zones, roads, territory ---------------------------------------------------------------------

export function drawGridLines(rc) {
  const { cv, vp, inner } = rc;
  const step = vp.gridStep;
  if (!step) return 'off';
  const w = vp.worldBBox;
  const xs = gridLines(w.minX, w.maxX, step);
  const ys = gridLines(w.minY, w.maxY, step);
  const white = [255, 255, 255];
  for (const x of xs) {
    const p = Math.round(vp.toPx({ x, y: 0 }).x);
    cv.fillRect(p, inner.y, 1, inner.h, white, Math.round(x / step) % 5 === 0 ? ALPHA.gridMajor : ALPHA.grid);
  }
  for (const y of ys) {
    const p = Math.round(vp.toPx({ x: 0, y }).y);
    cv.fillRect(inner.x, p, inner.w, 1, white, Math.round(y / step) % 5 === 0 ? ALPHA.gridMajor : ALPHA.grid);
  }
  rc.facts.grid = { stepUnits: step, linesX: xs.length, linesY: ys.length };
  return `${step} u`;
}

/** The fill alpha of the zone tint: `opts.zoneTint` (0 = outlines only .. 1), default ALPHA.zoneFill. */
export const zoneTintOf = (opts) => (Number.isFinite(opts?.zoneTint) ? Math.max(0, Math.min(1, opts.zoneTint)) : ALPHA.zoneFill);

export function drawZones(rc) {
  let n = 0;
  const kinds = new Map();
  const tint = zoneTintOf(rc.opts);
  for (const s of rc.shapes) {
    if (s.kind !== 'zone') continue;
    const bounds = safeShapeBounds(s);
    if (!rc.inView(bounds)) continue;
    const colour = kindColor(s.raw.kind ?? '');
    const rings = [rc.px(s.polygon)];
    if (tint > 0) rc.cv.fillRings(rings, colour, { alpha: tint });
    rc.cv.strokeRings(rings, { width: 1.5, color: colour, alpha: ALPHA.zoneLine });
    kinds.set(s.raw.kind ?? '', colour);
    n++;
  }
  rc.facts.zones = { inView: n, tint, tintsGround: n > 0 && tint > 0 && rc.has('ground') };
  for (const [kind, colour] of [...kinds].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    rc.addLegend({ kind: 'fill', swatch: [...colour], label: `zone: ${kind === '' ? '(no kind)' : kind}` });
  }
  return `${n} zone(s)`;
}

export function drawRoads(rc) {
  let n = 0;
  for (const e of rc.ground) {
    const path = e.shape.raw.road?.path;
    if (!Array.isArray(path) || path.length < 2 || !rc.inView(e.bounds)) continue;
    rc.cv.strokePath(rc.px(path), { width: 1, color: ROAD_LINE, alpha: 0.85, dash: [6, 4] });
    n++;
  }
  if (n > 0) rc.addLegend({ kind: 'line', swatch: [...ROAD_LINE], label: 'dashed white: road centre line' });
  return `${n} road(s)`;
}

export function drawTerritory(rc) {
  const rings = rc.territory.polygons.map((p) => rc.px(p));
  rc.cv.strokeRings(rings, { width: 3, color: [0, 0, 0], alpha: 0.5 });
  rc.cv.strokeRings(rings, { width: 1.5, color: TERRITORY_LINE, alpha: 0.9, dash: [10, 6] });
  const rect = { x0: rc.inner.x, y0: rc.inner.y, x1: rc.inner.x + rc.inner.w, y1: rc.inner.y + rc.inner.h };
  const visible = rings.some((ring) => ring.some((a, i) => clipSegment(a.x, a.y, ring[(i + 1) % ring.length].x, ring[(i + 1) % ring.length].y, rect)));
  if (visible) rc.addLegend({ kind: 'line', swatch: [...TERRITORY_LINE], label: 'dashed white: territory edge (a hard world edge)' });
  return `${rc.territory.polygons.length} polygon(s)`;
}

// ---- diff, highlight, issues, points ---------------------------------------------------------------------

function shapeRings(rc, shape) {
  if (shape.point) return null;
  return shape.polygon && shape.polygon.length >= 2 ? [rc.px(shape.polygon)] : null;
}

function outlineShape(rc, shape, colour, { width = 2, dash = null, fill = 0, alpha = 1 } = {}) {
  const { cv } = rc;
  if (shape.point) {
    if (!rc.vp.contains(shape.point, 12)) return;
    const p = rc.vp.toPx(shape.point);
    cv.strokeCircle(p.x, p.y, 9, { width: width + 2, color: [0, 0, 0], alpha: 0.55 });
    cv.strokeCircle(p.x, p.y, 9, { width, color: colour, alpha });
    return;
  }
  const rings = shapeRings(rc, shape);
  if (!rings) return;
  if (fill > 0 && shape.polygon.length >= 3) cv.fillRings(rings, colour, { alpha: fill });
  cv.strokeRings(rings, { width: width + 2, color: [0, 0, 0], alpha: 0.45, dash });
  cv.strokeRings(rings, { width, color: colour, alpha, dash });
}

/**
 * Before/after overlay: added shapes green, changed yellow (the old outline dashed orange), removed red dashed
 * (drawn from the older model). Each change gets a numbered plate (+n added, -n removed, ~n changed).
 * Returns the badge entities for the label placer (they are placed with top priority).
 */
/** A group of at least this many entries of one change, kind and set of changed fields shares ONE badge ("+x45") instead of 45 plates. */
export const DIFF_GROUP_FROM = 8;

/**
 * Groups diff entries that would only add badge noise: the same change (added / removed / changed), the same shape kind and, for
 * changed ones, the same fields (30 straw tufts that only changed colour). Numbers n are the 1-based row of the entry in the
 * numbered table (diffEntries order). Groups are numbered g = 1.. in order of their first entry.
 * @param {ReturnType<typeof diffEntries>} entries
 * @returns {Array<{ g: number, change: string, kind: string, fields: string[], members: number[], count: number }>}
 */
export function groupDiffEntries(entries) {
  const buckets = new Map();
  entries.forEach((e, i) => {
    const key = `${e.change}|${e.kind}|${(e.fields ?? []).join(',')}`;
    if (!buckets.has(key)) buckets.set(key, { change: e.change, kind: e.kind, fields: e.fields ?? [], members: [] });
    buckets.get(key).members.push(i + 1);
  });
  return [...buckets.values()].filter((b) => b.members.length >= DIFF_GROUP_FROM).map((b, i) => ({ g: i + 1, ...b, count: b.members.length }));
}

export function drawDiff(rc) {
  const diff = rc.opts.diff;
  if (!diff) return { note: 'none', badges: [], groups: [] };
  const entries = diffEntries(diff.diff);
  const outline = diff.style === 'outline'; // outlines only: nothing is filled, so the colours under the marks stay visible
  const fill = (a) => (outline ? 0 : a);
  const before = diff.beforeShapes;
  const groups = groupDiffEntries(entries);
  const grouped = new Map();
  for (const grp of groups) for (const m of grp.members) grouped.set(m, grp.g);
  const badges = [];
  let n = 0;
  for (const e of entries) {
    n++;
    const colour = e.change === 'added' ? DIFF_ADDED : e.change === 'removed' ? DIFF_REMOVED : DIFF_CHANGED;
    if (e.change === 'added') {
      const s = rc.shapeById.get(e.id);
      if (s) outlineShape(rc, s, colour, { width: 2, fill: fill(0.2) });
    } else if (e.change === 'removed') {
      const s = before.get(e.id);
      if (s) outlineShape(rc, s, colour, { width: 2, dash: [6, 4], fill: fill(0.12) });
    } else {
      const s = rc.shapeById.get(e.id);
      const old = before.get(e.id);
      if (old) outlineShape(rc, old, [255, 150, 60], { width: 1.5, dash: [4, 3], alpha: 0.9 });
      if (s) outlineShape(rc, s, colour, { width: 2, fill: fill(0.14) });
    }
    if (!grouped.has(n) && e.bbox && n <= MAX_BADGES) {
      const c = centreOf(e.bbox);
      if (rc.vp.contains(c)) {
        const prefix = e.change === 'added' ? '+' : e.change === 'removed' ? '-' : '~';
        badges.push({ n, change: e.change, id: e.id, kind: e.kind, name: e.name, text: `${prefix}${n}`, colour, world: { x: Math.round(c.x), y: Math.round(c.y) }, px: rc.vp.toPx(c) });
      }
    }
  }
  // one badge per group, at its biggest member
  const boxArea = (b) => (b.maxX - b.minX) * (b.maxY - b.minY);
  for (const grp of groups) {
    const biggest = grp.members.map((m) => entries[m - 1]).filter((e) => e.bbox).sort((a, b) => boxArea(b.bbox) - boxArea(a.bbox))[0];
    if (!biggest) continue;
    const c = centreOf(biggest.bbox);
    const colour = grp.change === 'added' ? DIFF_ADDED : grp.change === 'removed' ? DIFF_REMOVED : DIFF_CHANGED;
    const prefix = grp.change === 'added' ? '+' : grp.change === 'removed' ? '-' : '~';
    grp.world = { x: Math.round(c.x), y: Math.round(c.y) };
    if (rc.vp.contains(c)) badges.push({ g: grp.g, change: grp.change, kind: grp.kind, text: `${prefix}x${grp.count}`, colour, world: grp.world, px: rc.vp.toPx(c) });
  }
  rc.addLegend({ kind: outline ? 'line' : 'fill', swatch: [...DIFF_ADDED], label: `+n green${outline ? ' outline' : ''}: added since the compared state` });
  rc.addLegend({ kind: 'line', swatch: [...DIFF_REMOVED], label: '-n red dashed: removed (drawn from the older state)' });
  rc.addLegend({ kind: outline ? 'line' : 'fill', swatch: [...DIFF_CHANGED], label: `~n yellow${outline ? ' outline' : ''}: changed (old outline dashed orange)` });
  if (groups.length > 0) rc.addLegend({ kind: 'line', swatch: [...DIFF_CHANGED], label: '+xN / ~xN: N like entries (same change and kind) share one plate' });
  return { note: `${diff.diff.counts.added} added, ${diff.diff.counts.removed} removed, ${diff.diff.counts.changed} changed${outline ? ', outline style' : ''}`, badges, groups };
}

/** Plates "+1" / "-2" / "~3" for the diff entries, positioned by the placer. Returns the placed table. */
export function drawDiffBadges(rc, badges, placer) {
  const { cv } = rc;
  const placed = [];
  for (const b of badges) {
    const w = textWidth(b.text) + 6;
    const h = 11;
    const x = Math.round(b.px.x - w / 2);
    const y = Math.round(b.px.y - h / 2);
    const cands = [{ x, y, w, h }, { x, y: y - h - 4, w, h }, { x, y: y + h + 4, w, h }, { x: x + w + 3, y, w, h }, { x: x - w - 3, y, w, h }];
    const rect = cands.find((r) => placer.fits(r));
    if (!rect) {
      placed.push({ ...b, drawn: false });
      continue;
    }
    placer.place(rect);
    cv.fillRect(rect.x, rect.y, rect.w, rect.h, b.colour, 0.95);
    cv.strokeRect(rect.x, rect.y, rect.w, rect.h, [0, 0, 0], 0.8);
    cv.drawText(b.text, rect.x + 3, rect.y + 2, [0, 0, 0], { scale: 1, halo: null });
    placed.push({ ...b, drawn: true });
  }
  return placed;
}

/** Highlights the shapes named by `opts.highlight` (ids / names). Returns the resolved table. */
export function drawHighlight(rc) {
  const refs = rc.opts.highlight ?? [];
  if (refs.length === 0) return [];
  const { shapes, notFound, ambiguous } = resolveRefs(rc.model, refs);
  const table = [];
  for (const s of shapes) {
    const bounds = safeShapeBounds(s);
    const c = bounds ? centreOf(bounds) : null;
    const inView = bounds ? rc.inView(bounds) : false;
    if (inView) outlineShape(rc, s, HIGHLIGHT, { width: 3 });
    table.push({ id: s.id, kind: s.kind, name: s.name, world: c ? { x: Math.round(c.x), y: Math.round(c.y) } : null, inView });
  }
  if (notFound.length > 0) rc.warn('PRV-110', `highlight-not-found: no shape matches ${notFound.map((t) => JSON.stringify(t)).join(', ')}`, { where: { kind: 'param', name: 'highlight' }, hint: 'use a shape id or an exact name' });
  if (table.length > 0) rc.addLegend({ kind: 'line', swatch: [...HIGHLIGHT], label: 'yellow: highlighted shape' });
  rc.facts.highlightAmbiguous = ambiguous;
  return table;
}

/** Validation findings with a world position, as numbered round badges. Returns the numbered table. */
export function drawIssues(rc, placer) {
  const list = (rc.opts.diagnostics ?? []).filter((d) => d?.where && Number.isFinite(d.where.x) && Number.isFinite(d.where.y));
  const { cv } = rc;
  const table = [];
  let n = 0;
  for (const d of list) {
    n++;
    if (n > MAX_BADGES) break;
    const world = { x: d.where.x, y: d.where.y };
    const entry = { n, code: d.code, level: d.level, message: d.message, kind: d.where.kind, id: d.where.id ?? null, name: d.where.name ?? null, world, drawn: false };
    if (rc.vp.contains(world)) {
      const p = rc.vp.toPx(world);
      const rect = { x: Math.round(p.x) - 8, y: Math.round(p.y) - 8, w: 16, h: 16 };
      if (placer.fits(rect)) {
        placer.place(rect);
        const colour = ISSUE_COLOURS[d.level] ?? ISSUE_COLOURS.info;
        cv.fillCircle(p.x, p.y, 7.5, colour);
        cv.strokeCircle(p.x, p.y, 7.5, { width: 1.2, color: [255, 255, 255] });
        const text = String(n);
        cv.drawText(text, p.x - textWidth(text) / 2, p.y - 3.5, [255, 255, 255], { scale: 1, halo: null });
        entry.drawn = true;
      }
    }
    table.push(entry);
  }
  if (table.length > 0) rc.addLegend({ kind: 'dot', swatch: [...ISSUE_COLOURS.error], label: 'numbered red/orange/blue badge: validation error / warning / info' });
  return table;
}

/** Point dots; returns the label entities (points and zones) that are in view. */
export function drawPointDots(rc) {
  const { cv } = rc;
  const entities = [];
  const roles = new Map();
  if (rc.has('points')) {
    for (const s of rc.shapes) {
      if (s.kind !== 'point') continue;
      if (!Number.isFinite(s.point.x) || !Number.isFinite(s.point.y) || !rc.vp.contains(s.point)) continue;
      const style = pointStyle(s.raw);
      const p = rc.vp.toPx(s.point);
      cv.fillCircle(p.x, p.y, style.radius + 1.3, [0, 0, 0], 0.9);
      cv.fillCircle(p.x, p.y, style.radius, style.color);
      roles.set(style.role === 'point' ? `point: ${s.raw.kind ?? ''}` : style.role === 'spawn' ? 'Spawn' : 'NPC home (* Home)', style.color);
      const priority = style.role === 'spawn' ? 1 : style.role === 'home' ? 2 : 3;
      entities.push({ n: rc.markerNumber.get(s), type: 'point', id: s.id, name: s.name, kind: s.raw.kind ?? '', world: { x: s.point.x, y: s.point.y }, px: p, radius: Math.ceil(style.radius) + 1, priority, anchorType: 'dot', shape: s });
    }
  }
  if (rc.has('zones')) {
    for (const s of rc.shapes) {
      if (s.kind !== 'zone') continue;
      const bounds = safeShapeBounds(s);
      if (!rc.inView(bounds)) continue;
      const anchor = polygonLabelAnchor(s.polygon, rc.vp.worldBBox);
      if (!anchor) continue;
      const colour = kindColor(s.raw.kind ?? '');
      entities.push({ n: rc.markerNumber.get(s), type: 'zone', id: s.id, name: s.name, kind: s.raw.kind ?? '', world: { x: Math.round(anchor.x), y: Math.round(anchor.y) }, px: rc.vp.toPx(anchor), radius: 0, color: colour, priority: 4, anchorType: 'centre', shape: s });
    }
  }
  const roleRows = [...roles].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const kindRows = roleRows.filter(([label]) => label.startsWith('point: '));
  for (const [label, colour] of roleRows) {
    if (label.startsWith('point: ') && kindRows.indexOf(roleRows.find(([l]) => l === label)) >= 5) continue;
    rc.addLegend({ kind: 'dot', swatch: [...colour], label });
  }
  if (kindRows.length > 5) rc.addLegend({ kind: 'dot', swatch: [200, 200, 200], label: `+${kindRows.length - 5} more point kinds (see markers)` });
  return entities;
}

/** Ground colours the legend lists at most (the rest is counted in the last row). */
export const GROUND_LEGEND_MAX = 40;
/** Up to this many ground colours the legend PLATE lists with their names; more are drawn as the numbered chip STRIP along the top edge. */
export const GROUND_PLATE_ROWS = 12;

const clipLabel = (text, max) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

/**
 * Ground colours in view in PAINTER ORDER (the order in which each colour is first painted: the base wash first), each with the
 * names of the colorZones / roads that use it and the number of polygons. Row `chip` is the number drawn on the legend strip.
 * @returns {Array<{ kind: 'ground', swatch: number[], chip: number, label: string, short: string, count: number }>}
 */
export function groundLegend(rc) {
  const groups = new Map(); // insertion order = painter order of the first polygon of each colour
  for (const e of rc.ground) {
    if (e.problem || !rc.inView(e.bounds)) continue; // a polygon the game does not draw paints nothing
    const colour = parseColor(e.shape.raw.color ?? '') ?? BAD_COLOUR;
    const key = toHex(colour);
    if (!groups.has(key)) groups.set(key, { colour, names: [], count: 0 });
    const g = groups.get(key);
    g.count++;
    if (e.shape.name !== '' && !g.names.includes(e.shape.name)) g.names.push(e.shape.name);
  }
  return [...groups.values()].slice(0, GROUND_LEGEND_MAX).map((g, i) => {
    const names = g.names.slice(0, 3).join(', ') + (g.names.length > 3 ? ` +${g.names.length - 3}` : '');
    const tail = `${g.count} polygon${g.count === 1 ? '' : 's'}`;
    return { kind: 'ground', swatch: g.colour, chip: i + 1, label: `ground ${i + 1}: ${names || '(unnamed)'} (${tail})`, short: clipLabel(`${i + 1} ${names || '(unnamed)'} (${g.count})`, 40), count: g.count };
  });
}

// ---- scale bar, legend, gutter ---------------------------------------------------------------------------

/** Pixel rectangle the scale bar plate will use (reserved before the labels are placed). */
export function scaleBarLayout(rc) {
  const { vp, inner } = rc;
  const units = niceStep(150 / vp.scale);
  const barPx = Math.max(2, Math.round(units * vp.scale));
  const label = `${fmt(units)} u`;
  const plateW = Math.min(inner.w - 8, barPx + 14 + textWidth(label) + 8);
  const plate = { x: inner.x + 6, y: inner.y + inner.h - 28, w: plateW, h: 22 };
  return { units, barPx, label, plate };
}

export function drawScaleBar(rc, layout) {
  const { cv } = rc;
  const { barPx, label, plate, units } = layout;
  if (plate.w < 30 || plate.y < rc.inner.y) return null;
  cv.fillRect(plate.x, plate.y, plate.w, plate.h, [0, 0, 0], 0.55);
  const bx = plate.x + 7;
  const by = plate.y + 14;
  const bw = Math.min(barPx, plate.w - 14 - textWidth(label) - 8);
  cv.fillRect(bx, by, bw, 3, [255, 255, 255]);
  cv.fillRect(bx, by - 4, 1, 11, [255, 255, 255]);
  cv.fillRect(bx + bw, by - 4, 1, 11, [255, 255, 255]);
  cv.drawText(label, bx + bw + 6, by - 2, [255, 255, 255], { scale: 1, halo: null });
  return { units, px: bw };
}

const LEGEND_ROW_H = 11;
/** Longest legend label drawn on the image (characters; the full text is in the sidecar and the text summary). */
const LEGEND_LABEL_MAX = 64;

/**
 * The legend plate: the ground colours it is given (in painter order), then the overlay rows. Labels are cut to LEGEND_LABEL_MAX
 * characters; when the plate would cover too much of the picture the LAST overlay rows are dropped and a "+n more" row says so; when even
 * the first rows do not fit there is no plate (null: the caller draws the compact strip instead). `drawn` is the set of rows that are on
 * the image.
 * @param {RenderContext} rc
 * @param {ReturnType<typeof groundLegend>} [ground] the ground colours that go on the plate (default: those of this view while there are at most GROUND_PLATE_ROWS)
 * @returns {{ plate: { x: number, y: number, w: number, h: number }, rows: object[], drawn: Set<object>, dropped: number }|null}
 */
export function legendLayout(rc, ground = rc.has('ground') ? groundLegend(rc).slice(0, GROUND_PLATE_ROWS) : []) {
  const { inner } = rc;
  // the plate may take 55% of the width: labels are cut to fit it (a narrow window gets short labels, not no legend)
  const maxChars = Math.min(LEGEND_LABEL_MAX, Math.floor((inner.w * 0.55 - 30 + 1) / 6));
  if (maxChars < 14) return null;
  const groundRows = ground.map((g) => ({ ...g, label: clipLabel(g.short, maxChars), source: g }));
  const overlay = rc.legend.map((r) => ({ ...r, label: clipLabel(r.label, maxChars), source: r }));
  const build = (nOverlay) => {
    const rows = [...groundRows, ...overlay.slice(0, nOverlay)];
    const dropped = overlay.length - nOverlay;
    if (dropped > 0) rows.push({ kind: 'dot', swatch: [200, 200, 200], label: `+${dropped} more legend rows (text legend)`, source: null });
    return { rows, dropped };
  };
  for (let n = overlay.length; n >= 0; n--) {
    const { rows, dropped } = build(n);
    if (rows.length === 0) return null;
    const w = Math.max(...rows.map((r) => textWidth(r.label))) + 8 + 16 + 6;
    const h = rows.length * LEGEND_ROW_H + 6;
    if (w > inner.w * 0.55) return null;
    if (h > inner.h * 0.5) continue;
    return { plate: { x: inner.x + inner.w - w - 6, y: inner.y + inner.h - h - 6, w, h }, rows, drawn: new Set(rows.map((r) => r.source).filter(Boolean)), dropped };
  }
  return null;
}

/**
 * The compact legend strip, for a picture without room for the plate: one row along the top of the map window with a numbered chip
 * per ground colour in painter order (the numbers are the ones of the text legend). Chips that do not fit are counted in a "+n" chip.
 * @param {RenderContext} rc
 * @param {ReturnType<typeof groundLegend>} ground
 * @returns {{ plate: { x: number, y: number, w: number, h: number }, chips: Array<{ x: number, row: object }>, more: number, drawn: Set<object> }|null}
 */
export function legendStripLayout(rc, ground) {
  const { inner } = rc;
  if (ground.length === 0 || inner.w < 60 || inner.h < 40) return null;
  const gap = 3;
  let x = inner.x + 6;
  const limit = inner.x + inner.w - 6;
  const chips = [];
  for (const row of ground) {
    const w = 14 + textWidth(String(row.chip)) + 3;
    const reserve = ground.length > chips.length + 1 ? 24 : 0; // room for the "+n" chip
    if (x + w + reserve > limit) break;
    chips.push({ x, row, w });
    x += w + gap;
  }
  if (chips.length === 0) return null;
  const more = ground.length - chips.length;
  const w = Math.min(limit, x + (more > 0 ? 24 : 0)) - (inner.x + 6) + 6;
  return { plate: { x: inner.x + 3, y: inner.y + 4, w, h: 13 }, chips, more, drawn: new Set(chips.map((c) => c.row)) };
}

export function drawLegendStrip(rc, layout) {
  const { cv } = rc;
  const { plate, chips, more } = layout;
  cv.fillRect(plate.x, plate.y, plate.w, plate.h, [0, 0, 0], 0.62);
  for (const { x, row } of chips) {
    cv.fillRect(x, plate.y + 2, 12, 9, row.swatch);
    cv.strokeRect(x, plate.y + 2, 12, 9, [0, 0, 0], 0.5);
    cv.drawText(String(row.chip), x + 15, plate.y + 3, [235, 235, 235], { scale: 1, halo: null });
  }
  if (more > 0) {
    const last = chips[chips.length - 1];
    cv.drawText(`+${more}`, last.x + last.w + 3, plate.y + 3, [235, 235, 235], { scale: 1, halo: null });
  }
}

export function drawLegend(rc, layout) {
  const { cv } = rc;
  const { plate } = layout;
  cv.fillRect(plate.x, plate.y, plate.w, plate.h, [0, 0, 0], 0.62);
  let y = plate.y + 4;
  for (const row of layout.rows) {
    const sx = plate.x + 5;
    if (row.kind === 'ramp') {
      for (let i = 0; i < 12; i++) cv.fillRect(sx + i, y + 1, 1, 7, heatColor(i / 11));
    } else if (row.kind === 'dim') {
      cv.fillRect(sx, y + 1, 12, 7, [60, 60, 66]);
    } else if (row.kind === 'dot') {
      cv.fillCircle(sx + 6, y + 4.5, 3.2, row.swatch);
    } else if (row.kind === 'line') {
      cv.fillRect(sx, y + 3, 12, 2, row.swatch);
    } else if (row.kind === 'hatch') {
      cv.fillRect(sx, y + 1, 12, 7, [30, 30, 34]);
      for (let i = 0; i < 12; i += 4) cv.fillRect(sx + i, y + 1, 2, 7, row.swatch);
    } else {
      cv.fillRect(sx, y + 1, 12, 7, row.swatch);
      cv.strokeRect(sx, y + 1, 12, 7, [0, 0, 0], 0.5);
    }
    cv.drawText(row.label, plate.x + 5 + 16, y + 1, [235, 235, 235], { scale: 1, halo: null });
    y += LEGEND_ROW_H;
  }
}

/** Tick labels in the gutters (outside the map window; never covers content). */
export function drawGutter(rc) {
  const { cv, vp } = rc;
  const step = vp.gridStep;
  const g = vp.gutter;
  if (!step || (g.l === 0 && g.t === 0)) return;
  cv.clearClip();
  const w = vp.worldBBox;
  let lastRight = -Infinity;
  for (const x of gridLines(w.minX, w.maxX, step)) {
    const px = Math.round(vp.toPx({ x, y: 0 }).x);
    const text = String(Math.round(x));
    const tx = px + 2;
    if (tx <= lastRight + 4 || tx + textWidth(text) > vp.width) continue;
    cv.fillRect(px, g.t - 4, 1, 4, GUTTER_TEXT, 0.9);
    cv.drawText(text, tx, 2, GUTTER_TEXT, { scale: 1, halo: null });
    lastRight = tx + textWidth(text);
  }
  let lastBottom = -Infinity;
  for (const y of gridLines(w.minY, w.maxY, step)) {
    const py = Math.round(vp.toPx({ x: 0, y }).y);
    const text = String(Math.round(y));
    const ty = py - 3;
    if (ty <= lastBottom + 2 || ty < g.t - 2) continue;
    cv.fillRect(g.l - 4, py, 4, 1, GUTTER_TEXT, 0.9);
    cv.drawText(text, g.l - 6 - textWidth(text), ty, GUTTER_TEXT, { scale: 1, halo: null });
    lastBottom = ty + 7;
  }
}
