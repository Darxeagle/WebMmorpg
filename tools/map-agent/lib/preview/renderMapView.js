// renderMapView: THE library entry of the preview. A pure function of (model, territory, options):
// no clock, no randomness, no files; the same input gives the same pixels (the sidecar carries `rgbSha256`).
//
//   renderMapView(model, territory, opts) -> { width, height, rgb /* Buffer, RGB */, sidecar, text, diagnostics }
//
// opts (all optional):
//   view        'overview' | 'detail' | 'sheet'   picks the default layers and image size (default 'overview')
//   window      a window spec, see window.js (default: the whole territory)
//   size        long edge of the image in pixels (default 1400 / 1100 / sheet panels get theirs from the sheet)
//   layers      Set | string | string[]           an edit list or a final set, see presets.js
//   labels      'auto' | 'names' | 'numbers' | 'none'   (default 'auto')
//   grid        'auto' | 'off' | <step in world units>
//   obstacles   'raw' (default, every visible obstacle as drawn) | 'client' (saved baked, as players see) | 'both'
//   highlight   string[]                          ids / names to outline in yellow
//   heat        a TravelField (validation/field.js) for the heat layer, heatError: why there is none
//   diff        { diff: ModelDiff, before: MapModel, description }   marks added/removed/changed shapes
//   diagnostics Diagnostic[]                      findings with where.x/y are drawn by the `issues` layer
//   gutter      false: no margin with coordinate numbers
//   info        { rev, hash } copied into the sidecar (not part of the picture)
//
// The territory must be a Territory (or an object with `polygons`, which is validated and wrapped).

import { drawHierarchy } from './hierarchy.js';
import { Canvas } from '../render/raster.js';
import { sha256Hex } from '../kernel/hash.js';
import { iterShapes, shapesById } from '../doc/shapes.js';
import { Territory } from '../territory/Territory.js';
import { resolveLayers, LAYER_ORDER, DEFAULT_SIZES } from './presets.js';
import { resolveWindow, safeShapeBounds } from './window.js';
import { makeViewport, transformBlock, round3 } from './viewport.js';
import { Placer, placeLabels, placeLookLabels, effectiveLabelMode } from './labels.js';
import { GUTTER_BG } from './palette.js';
import { describeView } from './describe.js';
import {
  RenderContext, drawBackground, drawGround, drawUnpainted, drawObstacles, drawVegetation, drawLook, drawLookDiff, drawBarriers, drawOutlines, drawOutside, drawNavmesh, drawHeat, drawGridLines, drawZones, drawRoads,
  drawDecor, drawTerritory, drawDiff, drawDiffBadges, drawHighlight, drawIssues, drawPointDots, scaleBarLayout, drawScaleBar, legendLayout, drawLegend, legendStripLayout, drawLegendStrip, drawGutter, groundLegend, GROUND_PLATE_ROWS,
} from './layers.js';
import { toHex } from '../kernel/color.js';import { VEGETATION_KINDS } from '../bridge/editorBridge.js';
import { diffEntries } from './diff.js';
import './codes.js';

export const SIDECAR_VERSION = 1;

/** Image edge above which 7 px text may be unreadable after a viewer downscale. */
const LEGIBLE_EDGE = 1600;

function asTerritory(territory) {
  if (territory instanceof Territory) return territory;
  const polygons = territory?.polygons ?? territory;
  return Territory.fromPolygons(polygons);
}

function countInView(rc) {
  const counts = { colorZones: 0, roads: 0, rects: 0, polygons: 0, grids: 0, zones: 0, points: 0, bakedObstacles: 0 };
  for (const s of rc.shapes) {
    if (s.kind === 'point') {
      if (Number.isFinite(s.point.x) && Number.isFinite(s.point.y) && rc.vp.contains(s.point)) counts.points++;
      continue;
    }
    if (s.kind === 'decor') {
      if (Number.isFinite(s.point.x) && Number.isFinite(s.point.y) && rc.vp.contains(s.point)) counts.decor = (counts.decor ?? 0) + 1; // (a key only for maps that have decor)
      continue;
    }
    if (!rc.inView(safeShapeBounds(s))) continue;
    if (s.kind === 'colorZone') counts.colorZones++;
    else if (s.kind === 'road') counts.roads++;
    else if (s.kind === 'rect') counts.rects++;
    else if (s.kind === 'polygon') counts.polygons++;
    else if (s.kind === 'grid') counts.grids++;
    else if (s.kind === 'zone') counts.zones++;
    else if (s.kind === 'bakedObstacle') counts.bakedObstacles++;
  }
  return counts;
}

/**
 * @typedef {object} ViewResult
 * @property {number} width
 * @property {number} height
 * @property {Buffer} rgb RGB bytes, row-major (pass to encodePng)
 * @property {object} sidecar the machine-readable description (see README.md)
 * @property {string[]} text the plain-text summary, one line per entry
 * @property {import('../kernel/diagnostics.js').Diagnostic[]} diagnostics
 * @property {import('./viewport.js').Viewport} viewport
 */

/**
 * @param {import('../bridge/editorBridge.js').MapModel} model read-only: never modified
 * @param {import('../territory/Territory.js').Territory | { polygons: any[] }} territory
 * @param {object} [opts] see the header of this file
 * @returns {ViewResult}
 */
export function renderMapView(model, territory, opts = {}) {
  const terr = asTerritory(territory);
  const view = opts.view ?? 'overview';
  const layers = opts.layers instanceof Set ? opts.layers : resolveLayers(view, opts.layers, { obstacles: opts.obstacles, look: true });
  const size = opts.size ?? DEFAULT_SIZES[view] ?? 1400;
  const win = resolveWindow(opts.window ?? { kind: 'territory' }, { model, territory: terr });
  const vp = makeViewport({ ...win.viewport, size, gutter: opts.gutter !== false, grid: layers.has('grid') ? (opts.grid ?? 'auto') : 'off' });

  const cv = new Canvas(vp.width, vp.height, GUTTER_BG);
  const options = { ...opts, obstacles: opts.obstacles ?? 'raw', labels: opts.labels ?? 'auto' };
  if (options.diff && !options.diff.beforeShapes) {
    options.diff = { ...options.diff, beforeShapes: shapesById(iterShapes(options.diff.before)) };
  }
  const rc = new RenderContext({ cv, vp, model, territory: terr, opts: options, layers });
  if (vp.sizeCapped) rc.warn('PRV-112', `view-adjusted: the image size was capped at 2000 px (asked ${size})`, { where: { kind: 'param', name: 'size' } });

  const inner = vp.innerRect;
  cv.setClip(inner.x, inner.y, inner.w, inner.h);
  const notes = {};
  const run = (name, fn) => {
    if (layers.has(name)) notes[name] = fn(rc);
  };
  drawBackground(rc);
  run('ground', drawGround);
  run('unpainted', drawUnpainted);
  run('obstacles', drawObstacles);
  run('forest', drawVegetation); // the forest layer draws the forests and the bushes
  run('look', drawLook);
  run('lookdiff', drawLookDiff);
  run('barriers', drawBarriers);
  run('outlines', drawOutlines);
  run('outside', drawOutside);
  run('navmesh', drawNavmesh);
  run('heat', drawHeat);
  run('grid', drawGridLines);
  run('zones', drawZones);
  run('roads', drawRoads);
  run('decor', drawDecor);
  run('hierarchy', drawHierarchy);
  run('territory', drawTerritory);
  const diffDrawn = options.diff ? drawDiff(rc) : null;
  const highlightTable = drawHighlight(rc);
  const entities = drawPointDots(rc);

  // ---- text: reservations first (scale bar, legend), then badges, then labels --------------
  const scaleLayout = layers.has('scale') ? scaleBarLayout(rc) : null;
  // legend: the ground colours in painter order + the overlay rows on a plate. With many ground colours (or no room for the plate) the
  // ground colours are a compact strip of numbered chips along the top edge instead (never nothing at all while the legend layer is on)
  const ground = layers.has('ground') ? groundLegend(rc) : [];
  const groundOnPlate = ground.length <= GROUND_PLATE_ROWS;
  const legendBox = layers.has('legend') ? legendLayout(rc, groundOnPlate ? ground : []) : null;
  const legendStrip = layers.has('legend') && ground.length > 0 && (!groundOnPlate || !legendBox) ? legendStripLayout(rc, ground) : null;
  const placer = new Placer({ x: inner.x, y: inner.y, w: inner.w, h: inner.h }, [...(scaleLayout ? [scaleLayout.plate] : []), ...(legendBox ? [legendBox.plate] : []), ...(legendStrip ? [legendStrip.plate] : [])]);

  const diffTable = diffDrawn ? drawDiffBadges(rc, diffDrawn.badges, placer) : [];
  const issueTable = layers.has('issues') ? drawIssues(rc, placer) : [];
  const mode = effectiveLabelMode(options.labels, entities.length);
  const outcomes = placeLabels(cv, entities, mode, placer);
  const lookLabels = layers.has('look') ? placeLookLabels(cv, rc.lookLabels, placer) : null; // (the height / depth labels get what the point and zone labels left free)
  if (lookLabels && rc.facts.look?.labels === 'queued') rc.facts.look.labels = lookLabels;

  const scaleBar = scaleLayout ? drawScaleBar(rc, scaleLayout) : null;
  if (legendBox) drawLegend(rc, legendBox);
  if (legendStrip) drawLegendStrip(rc, legendStrip);
  const legendRowsOnImage = new Set([...(legendBox?.drawn ?? []), ...(legendStrip?.drawn ?? [])]);
  cv.clearClip();
  drawGutter(rc);

  // ---- tables ------------------------------------------------------------------------------------------
  const markers = entities
    .map((e) => ({
      n: e.n,
      type: e.type,
      id: e.id,
      name: e.name,
      kind: e.kind,
      world: e.world,
      px: { x: Math.round(e.px.x), y: Math.round(e.px.y) },
      label: outcomes.get(e)?.outcome ?? 'none',
    }))
    .sort((a, b) => a.n - b.n);
  const dropped = markers.filter((m) => m.label === 'dropped').map((m) => ({ n: m.n, name: m.name }));
  if (dropped.length > 0) rc.warn('PRV-104', `labels-dropped: ${dropped.length} label(s) did not fit and were left out; they are in the marker table`, { where: { kind: 'map' }, hint: 'zoom in (--crop / --center / --around) or use --labels numbers' });
  if ((vp.width > LEGIBLE_EDGE || vp.height > LEGIBLE_EDGE) && options.labels !== 'none' && view !== 'sheet') {
    rc.warn('PRV-105', `legibility: the image is ${vp.width}x${vp.height} px; viewers downscale above ~1600 px and the 7 px text may become unreadable`, { where: { kind: 'param', name: 'size' }, hint: 'use --size 1400 or smaller, or crop to a smaller window' });
  }

  const territoryBounds = terr.bounds;
  // the look block: the numbers of the drawn masses, holes and the drawn-versus-collision mismatch (for a map that states a look, or when a look layer is drawn)
  const lookBlock = rc.facts.look ?? (layers.has('lookdiff') || (typeof model.look === 'string' && model.look !== '') ? { ...rc.lookModel().facts, mapLook: typeof model.look === 'string' ? model.look : '' } : null);
  const sidecar = {
    version: SIDECAR_VERSION,
    kind: 'view',
    map: { mapId: model.mapId, name: model.name, navMeshPadding: model.navMeshPadding, ...(options.info ?? {}) },
    image: { width: vp.width, height: vp.height, rgbSha256: sha256Hex(cv.data) },
    view: { kind: view, window: win.kind, description: win.description, size },
    transform: transformBlock(vp),
    territory: { kind: terr.kind, spec: terr.spec, fingerprint: terr.fingerprint, polygons: terr.polygons.length, bbox: territoryBounds, areaUnits2: Math.round(terr.area) },
    layers: LAYER_ORDER.map((name) => ({ name, drawn: layers.has(name), ...(layers.has(name) && notes[name] !== undefined ? { note: String(notes[name]) } : {}) })),
    labels: { requested: options.labels, used: mode, dropped: dropped.length },
    obstacles: layers.has('obstacles') ? rc.facts.obstacles ?? null : null,
    barriers: layers.has('barriers') ? rc.facts.barriers ?? null : null,
    ...(lookBlock ? { look: lookBlock } : {}),
    ...(layers.has('decor') && rc.facts.decor?.total > 0 ? { decor: rc.facts.decor } : {}), // (a key only for maps that have decor)
    ...Object.fromEntries(Object.values(VEGETATION_KINDS).filter((row) => layers.has('forest') && rc.facts[row.word]?.pieces > 0).map((row) => [row.word, rc.facts[row.word]])), // (`forest`, `bushes`: a key only for maps that have a visible piece of the kind)
    grid: vp.gridStep ? { stepUnits: vp.gridStep } : null,
    scaleBar,
    legendMode: legendBox && legendStrip ? 'plate+strip' : legendBox ? 'plate' : legendStrip ? 'strip' : 'none',
    legend: [
      ...ground.map((r) => ({ swatch: toHex(r.swatch), kind: r.kind, chip: r.chip, label: r.label, ...(legendRowsOnImage.has(r) ? {} : { onImage: false }) })),
      ...rc.legend.map((r) => ({ swatch: r.swatch ? toHex(r.swatch) : null, kind: r.kind, label: r.label, ...(legendRowsOnImage.has(r) ? {} : { onImage: false }) })),
    ],
    inView: countInView(rc),
    markers,
    droppedLabels: dropped,
    highlight: highlightTable,
    issues: issueTable,
    diff: options.diff
      ? {
          description: options.diff.description ?? '',
          style: options.diff.style ?? 'overlay',
          ...(options.diff.diff.filteredKinds ? { filteredKinds: options.diff.diff.filteredKinds } : {}),
          counts: options.diff.diff.counts,
          mapFields: options.diff.diff.mapFields,
          // like entries (30 colour changes) share one plate: their rows say which group, the groups table has the plate
          groups: (diffDrawn?.groups ?? []).map((g) => ({ g: g.g, change: g.change, kind: g.kind, ...(g.fields.length > 0 ? { fields: g.fields } : {}), count: g.count, entries: [g.members[0], g.members[g.members.length - 1]], world: g.world ?? null, badgeDrawn: diffTable.some((t) => t.g === g.g && t.drawn) })),
          entries: diffEntries(options.diff.diff)
            .slice(0, 200)
            .map((e, i) => {
              const placed = diffTable.find((t) => t.n === i + 1);
              const grp = (diffDrawn?.groups ?? []).find((g) => g.members.includes(i + 1));
              return { n: i + 1, change: e.change, kind: e.kind, id: e.id, name: e.name, bbox: e.bbox ? { minX: round3(e.bbox.minX), minY: round3(e.bbox.minY), maxX: round3(e.bbox.maxX), maxY: round3(e.bbox.maxY) } : null, ...(e.fields ? { fields: e.fields } : {}), ...(grp ? { group: grp.g } : {}), badgeDrawn: placed ? placed.drawn : false };
            }),
        }
      : null,
    zones: rc.facts.zones ?? null,
    heat: rc.facts.heat ?? null,
    outside: rc.facts.outside ?? null,
    unpainted: rc.facts.unpainted ?? null,
    skippedPolygons: rc.facts.skippedPolygons ?? [],
    navmesh: rc.facts.navmesh ?? null,
    warnings: rc.diagnostics.map((d) => ({ code: d.code, level: d.level, message: d.message, ...(d.where?.id ? { id: d.where.id } : {}), ...(d.hint ? { hint: d.hint } : {}), ...(d.count !== undefined ? { count: d.count } : {}) })),
  };
  const result = { width: vp.width, height: vp.height, rgb: cv.data, sidecar, text: [], diagnostics: rc.diagnostics, viewport: vp };
  result.text = describeView(sidecar);
  return result;
}
