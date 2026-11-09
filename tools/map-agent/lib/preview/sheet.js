// Contact sheets: several windows/scales of the same map in ONE image (<= 2000 px on the long edge, the size
// image viewers keep), each panel with a caption and its own transform in the sidecar.
//
//   renderSheet(model, territory, opts)          overview + up to 3 detail windows (given as opts.windows, or picked
//                                                automatically around the highlighted shapes / one cluster of the changes
//                                                of a diff each / Spawn and the busiest areas)
//   renderBeforeAfter(model, territory, before, opts)  two panels with the SAME window: before | after (+ diff marks)
//   composeSheet(panels, opts)                   the layout step alone (tests, custom sheets)
//   autoWindows(model, territory, opts)          the window picking alone
//
// Panel pixel -> sheet pixel: add the panel's `origin` (sidecar.panels[i].origin).

import { Canvas } from '../render/raster.js';
import { sha256Hex } from '../kernel/hash.js';
import { asciiSafe } from '../kernel/diagnostics.js';
import { findSpawn } from '../kernel/contract.js';
import { renderMapView } from './renderMapView.js';
import { describeView, dryRunLine } from './describe.js';
import { resolveWindow, resolveRefs, safeShapeBounds, padBox, atLeast, unionBox, boxesOverlap, clusterBoxes, DEFAULT_MIN_SIZE } from './window.js';
import { diffEntries } from './diff.js';
import { MAX_EDGE } from './viewport.js';
import './codes.js';

export const SHEET_GAP = 8;
export const SHEET_CAPTION_H = 20;
export const MAX_DETAIL_WINDOWS = 3;
const SHEET_BG = [30, 30, 34];
const CAPTION = [255, 255, 255];

const fmt = (n) => String(Math.round(n));
const area = (b) => (b.maxX - b.minX) * (b.maxY - b.minY);

/** Columns for n panels: 1 -> 1, otherwise 2. */
export function sheetColumns(n) {
  return n <= 1 ? 1 : 2;
}

/**
 * The long edge each panel is rendered at so that the composed sheet stays within `maxLong`.
 * @param {number} n panel count
 * @param {{ maxLong?: number, single?: number }} [opts] `single`: size of a lone panel (default 1400)
 */
export function sheetTileSize(n, { maxLong = MAX_EDGE, single = 1400 } = {}) {
  const c = sheetColumns(n);
  const r = Math.ceil(n / c);
  const byWidth = Math.floor((maxLong - SHEET_GAP * (c - 1)) / c);
  const byHeight = Math.floor((maxLong - SHEET_GAP * (r - 1)) / r) - SHEET_CAPTION_H;
  const tile = Math.min(byWidth, byHeight);
  return n <= 1 ? Math.min(single, tile) : tile;
}

/**
 * Lays rendered views out in a grid with captions.
 * @param {{ caption: string, view: import('./renderMapView.js').ViewResult }[]} panels
 * @param {{ columns?: number, maxLong?: number, map?: object }} [opts]
 * @returns {import('./renderMapView.js').ViewResult}
 */
export function composeSheet(panels, { columns = sheetColumns(panels.length), maxLong = MAX_EDGE, map = null } = {}) {
  if (panels.length === 0) throw new RangeError('composeSheet needs at least one panel');
  const rows = Math.ceil(panels.length / columns);
  const colW = new Array(columns).fill(0);
  const rowH = new Array(rows).fill(0);
  panels.forEach((p, i) => {
    const c = i % columns;
    const r = Math.floor(i / columns);
    colW[c] = Math.max(colW[c], p.view.width);
    rowH[r] = Math.max(rowH[r], p.view.height + SHEET_CAPTION_H);
  });
  const width = colW.reduce((a, b) => a + b, 0) + SHEET_GAP * (columns - 1);
  const height = rowH.reduce((a, b) => a + b, 0) + SHEET_GAP * (rows - 1);
  if (width > maxLong || height > maxLong) throw new RangeError(`the sheet would be ${width}x${height} px, above the ${maxLong} px limit; render the panels smaller`);
  const cv = new Canvas(width, height, SHEET_BG);
  const placed = [];
  panels.forEach((p, i) => {
    const c = i % columns;
    const r = Math.floor(i / columns);
    const cx = colW.slice(0, c).reduce((a, b) => a + b, 0) + SHEET_GAP * c;
    const cy = rowH.slice(0, r).reduce((a, b) => a + b, 0) + SHEET_GAP * r;
    cv.drawText(asciiSafe(p.caption).slice(0, Math.floor((p.view.width - 4) / 12)), cx + 2, cy + 3, CAPTION, { scale: 2, halo: null });
    const origin = { x: cx, y: cy + SHEET_CAPTION_H };
    cv.blit({ width: p.view.width, height: p.view.height, data: p.view.rgb }, origin.x, origin.y);
    placed.push({ index: i + 1, caption: p.caption, origin, size: { width: p.view.width, height: p.view.height }, sidecar: p.view.sidecar });
  });
  const diagnostics = [];
  const seen = new Set();
  for (const p of panels) {
    for (const d of p.view.diagnostics) {
      const key = `${d.code}|${d.message}`;
      if (!seen.has(key)) {
        seen.add(key);
        diagnostics.push(d);
      }
    }
  }
  const sidecar = {
    version: 1,
    kind: 'sheet',
    map: map ?? panels[0].view.sidecar.map,
    image: { width, height, rgbSha256: sha256Hex(cv.data) },
    layout: { columns, rows, gap: SHEET_GAP, captionHeight: SHEET_CAPTION_H },
    panels: placed,
    warnings: diagnostics.map((d) => ({ code: d.code, level: d.level, message: d.message, ...(d.hint ? { hint: d.hint } : {}) })),
  };
  return { width, height, rgb: cv.data, sidecar, text: describeSheet(sidecar), diagnostics, viewport: panels[0].view.viewport };
}

/** Plain-text summary of a sheet (see describeView for a single panel). */
export function describeSheet(sidecar, { maxMarkerLines = 20, sidecarPath } = {}) {
  const lines = [];
  if (sidecar.dryRun) lines.push(dryRunLine(sidecar.dryRun));
  lines.push(`Contact sheet: ${sidecar.map.mapId} "${asciiSafe(sidecar.map.name ?? '')}", ${sidecar.panels.length} panel(s), image ${sidecar.image.width}x${sidecar.image.height} px (panel pixel + origin = sheet pixel).`);
  for (const p of sidecar.panels) {
    const t = p.sidecar.transform;
    const w = t.worldBBox;
    lines.push(`Panel ${p.index} "${asciiSafe(p.caption)}": origin (${p.origin.x}, ${p.origin.y}), ${p.size.width}x${p.size.height} px, x ${fmt(w.minX)}..${fmt(w.maxX)}, y ${fmt(w.minY)}..${fmt(w.maxY)}, 1 px = ${Math.round(t.unitsPerPx * 100) / 100} u; pixel = (world - (${Math.round(t.originWorld.x * 10) / 10}, ${Math.round(t.originWorld.y * 10) / 10})) * ${Math.round(t.scale * 10000) / 10000} + (${t.innerRect.x}, ${t.innerRect.y}) inside the panel.`);
  }
  const first = describeView(sidecar.panels[0].sidecar, { maxMarkerLines, sidecarPath });
  // the per-panel header lines are above; what follows is the content of the first (overview) panel
  const keep = first.filter((l, i) => i >= 3);
  lines.push(`Overview panel content:`);
  for (const l of keep) lines.push(l);
  if (sidecar.panels.length > 1) {
    const extra = sidecar.warnings.filter((w) => !sidecar.panels[0].sidecar.warnings.some((x) => x.code === w.code && x.message === w.message));
    if (extra.length > 0) {
      lines.push('More warnings from the other panels:');
      for (const w of extra) lines.push(`  - [${w.code} ${w.level}] ${w.message}`);
    }
  }
  return lines;
}

// ---- window picking --------------------------------------------------------------------------------------

function mergeOverlapping(boxes) {
  const list = boxes.map((b) => ({ ...b }));
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < list.length && !merged; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (boxesOverlap(list[i], list[j])) {
          list[i] = unionBox(list[i], list[j]);
          list.splice(j, 1);
          merged = true;
          break;
        }
      }
    }
  }
  return list;
}

function reduceTo(boxes, max) {
  const list = [...boxes];
  while (list.length > max) {
    let best = null;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const u = unionBox(list[i], list[j]);
        const a = area(u);
        if (!best || a < best.a) best = { i, j, u, a };
      }
    }
    list[best.i] = best.u;
    list.splice(best.j, 1);
  }
  return list;
}

/** Spawn's surroundings and the two busiest 1000-unit cells of points (used when nothing is highlighted/changed). */
function defaultFocusBoxes(model) {
  const boxes = [];
  const points = (model.points ?? []).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  const spawn = findSpawn({ points });
  if (spawn) boxes.push({ minX: spawn.x - 500, minY: spawn.y - 500, maxX: spawn.x + 500, maxY: spawn.y + 500 });
  const cells = new Map();
  for (const p of points) {
    const key = `${Math.floor(p.x / 1000)},${Math.floor(p.y / 1000)}`;
    if (!cells.has(key)) cells.set(key, { cx: Math.floor(p.x / 1000), cy: Math.floor(p.y / 1000), pts: [] });
    cells.get(key).pts.push(p);
  }
  const ranked = [...cells.values()].sort((a, b) => b.pts.length - a.pts.length || a.cx - b.cx || a.cy - b.cy);
  for (const cell of ranked) {
    if (boxes.length >= 3) break;
    const b = {
      minX: Math.min(...cell.pts.map((p) => p.x)),
      minY: Math.min(...cell.pts.map((p) => p.y)),
      maxX: Math.max(...cell.pts.map((p) => p.x)),
      maxY: Math.max(...cell.pts.map((p) => p.y)),
    };
    if (boxes.some((o) => boxesOverlap(atLeast(padBox(b, 0.25), DEFAULT_MIN_SIZE), atLeast(padBox(o, 0.25), DEFAULT_MIN_SIZE)))) continue;
    boxes.push(b);
  }
  return boxes;
}

/** Windows that mostly lie inside an earlier (bigger cluster's) window add nothing: dropped. */
function dropNested(windows) {
  const kept = [];
  for (const w of windows) {
    const covered = kept.some((k) => {
      const ix = Math.min(k.maxX, w.maxX) - Math.max(k.minX, w.minX), iy = Math.min(k.maxY, w.maxY) - Math.max(k.minY, w.minY);
      return ix > 0 && iy > 0 && (ix * iy) / area(w) > 0.6;
    });
    if (!covered) kept.push(w);
  }
  return kept;
}

/**
 * Up to `max` detail windows for a contact sheet.
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {{ boxes?: import('./window.js').BBox[], max?: number, cluster?: boolean, limit?: number }} [opts] `boxes`: what deserves a close look (highlighted
 *   shapes, changed shapes); none given = Spawn and the busiest areas. `cluster`: the boxes are the changes of a diff, which may be
 *   hundreds spread over the whole map: they are split into spatial clusters (clusterBoxes), one window each, instead of merged
 *   while they overlap (a chain of overlapping changes would give ONE window as big as the map). `limit`: no window of a cluster is
 *   wider or higher than this many units (centred on the mean of the cluster's changes): a detail window must stay a detail
 * @returns {import('./window.js').BBox[]} padded (25%, clusters 15%), at least 600 units, overlapping ones merged
 */
export function autoWindows(model, { boxes = [], max = MAX_DETAIL_WINDOWS, cluster = false, limit = Infinity } = {}) {
  const given = boxes.filter(Boolean);
  if (cluster && given.length > 0) {
    const windows = clusterBoxes(given, max).map((c) => {
      const b = padBox(c.box, 0.15);
      const span = Math.max(limit, DEFAULT_MIN_SIZE);
      if (b.maxX - b.minX > span) Object.assign(b, { minX: c.centre.x - span / 2, maxX: c.centre.x + span / 2 });
      if (b.maxY - b.minY > span) Object.assign(b, { minY: c.centre.y - span / 2, maxY: c.centre.y + span / 2 });
      return atLeast(b, DEFAULT_MIN_SIZE);
    });
    return dropNested(windows).slice(0, max);
  }
  const source = given.length > 0 ? given : defaultFocusBoxes(model);
  const padded = source.map((b) => atLeast(padBox(b, 0.25), DEFAULT_MIN_SIZE));
  return reduceTo(mergeOverlapping(padded), max).slice(0, max);
}

// ---- orchestration ---------------------------------------------------------------------------------------

/** Boxes worth a close look: the highlighted shapes, else the changed shapes of the diff (`cluster`: these are diff entries). */
function focusBoxes(model, opts) {
  const boxes = [];
  if ((opts.highlight ?? []).length > 0) {
    for (const s of resolveRefs(model, opts.highlight).shapes) boxes.push(safeShapeBounds(s));
  }
  if (boxes.filter(Boolean).length > 0) return { boxes, cluster: false };
  if (opts.diff) for (const e of diffEntries(opts.diff.diff)) boxes.push(e.bbox);
  return { boxes, cluster: boxes.length > 0 };
}

/**
 * Overview + detail windows in one image.
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {import('../territory/Territory.js').Territory} territory
 * @param {object} [opts] renderMapView options plus `windows?: WindowSpec[]` (explicit detail windows) and `maxWindows?`
 * @returns {import('./renderMapView.js').ViewResult}
 */
export function renderSheet(model, territory, opts = {}) {
  const { windows, maxWindows = MAX_DETAIL_WINDOWS, size: sheetMax = MAX_EDGE, ...view } = opts;
  // a detail window of a diff cluster is at most 40% of the territory across (1200 units at least): a detail, not a second overview
  const tb = territory.bounds;
  const limit = Math.max(2 * DEFAULT_MIN_SIZE, 0.4 * Math.max(tb.maxX - tb.minX, tb.maxY - tb.minY));
  const details = windows ?? autoWindows(model, { ...focusBoxes(model, opts), max: maxWindows, limit }).map((bbox) => ({ kind: 'bbox', bbox }));
  const n = 1 + details.length;
  const tile = sheetTileSize(n, { maxLong: Math.min(sheetMax, MAX_EDGE) });
  const panels = [];
  const overview = renderMapView(model, territory, { ...view, view: 'sheet', size: tile, window: view.window ?? { kind: 'territory' } });
  panels.push({ caption: 'OVERVIEW', view: overview });
  details.forEach((spec, i) => {
    const win = resolveWindow(spec, { model, territory });
    const v = renderMapView(model, territory, { ...view, view: 'sheet', size: tile, window: { kind: 'raw', viewport: win.viewport, description: win.description } });
    const b = v.sidecar.transform.worldBBox;
    panels.push({ caption: `DETAIL ${i + 1}: x ${fmt(b.minX)}..${fmt(b.maxX)}, y ${fmt(b.minY)}..${fmt(b.maxY)}`, view: v });
  });
  return composeSheet(panels, { map: overview.sidecar.map, maxLong: Math.min(sheetMax, MAX_EDGE) });
}

/**
 * Before | after of the same window (the after panel carries the diff marks).
 * @param {import('../bridge/editorBridge.js').MapModel} after
 * @param {import('../territory/Territory.js').Territory} territory
 * @param {{ model: any, diff: any, description: string }} base the older state, its diff against `after`
 * @param {object} [opts] renderMapView options
 */
export function renderBeforeAfter(after, territory, base, opts = {}) {
  const { size: sheetMax = MAX_EDGE, ...view } = opts;
  const tile = sheetTileSize(2, { maxLong: Math.min(sheetMax, MAX_EDGE) });
  const win = resolveWindow(view.window ?? { kind: 'territory' }, { model: after, territory });
  const common = { ...view, view: 'sheet', size: tile, window: { kind: 'raw', viewport: win.viewport, description: win.description } };
  const beforeView = renderMapView(base.model, territory, { ...common, diff: undefined, highlight: [] });
  const afterView = renderMapView(after, territory, { ...common, diff: { diff: base.diff, before: base.model, description: base.description } });
  return composeSheet(
    [
      { caption: `BEFORE: ${base.description}`, view: beforeView },
      { caption: 'AFTER: current', view: afterView },
    ],
    { map: afterView.sidecar.map, maxLong: Math.min(sheetMax, MAX_EDGE) },
  );
}
