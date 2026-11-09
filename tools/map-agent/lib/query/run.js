// Maps the `query` command's flags onto the library functions and collects the advisory diagnostics. Kept out of the
// command file so the CLI layer stays thin and tests can call runQuery() with a context directly.

import { AgentError } from '../kernel/errors.js';
import { diag, asciiSafe } from '../kernel/diagnostics.js';
import './codes.js';
import { at } from './at.js';
import { nearest } from './nearest.js';
import { measure } from './measure.js';
import { list, names, summary, parseBbox } from './inventory.js';
import { lineOfSight, path } from './route.js';
import { findFreePositions, largestEmptyCircle } from './free.js';
import { tags } from './tags.js';
import { palette } from './palette.js';
import { decor } from './decor.js';
import { queryField } from './index.js';
import { fitSummary } from './summary.js';
import { VEGETATION_KINDS, FOREST_KIND } from '../bridge/editorBridge.js';

/** The nested view of `tags` as indented lines: "camp (1 shape, 4 with children)". */
function treeLines(nodes, depth = 0) {
  return nodes.flatMap((n) => [`${'  '.repeat(depth)}${n.tag} (${n.shapes} shape${n.shapes === 1 ? '' : 's'}${n.children.length > 0 ? `, ${n.subtreeShapes} with children` : ''})`, ...treeLines(n.children, depth + 1)]);
}

export const QUERY_WHATS = Object.freeze(['summary', 'names', 'list', 'at', 'nearest', 'measure', 'free', 'empty', 'los', 'path', 'field', 'tags', 'palette', 'decor']);

const needs = (what, args, keys) => {
  const missing = keys.filter((k) => !Number.isFinite(args[k]));
  if (missing.length > 0) {
    throw new AgentError('QRY-001', `query ${what} needs ${missing.map((k) => `--${k}`).join(' and ')}`, {
      where: { kind: 'param', name: missing[0] },
      hint: 'a negative number needs the = form, e.g. --x=-250',
    });
  }
};

/**
 * `--rect x,y,w,h` (top-left corner + size, the form `preview --crop` takes) as the corner box `[minX, minY, maxX, maxY]`.
 * @param {string|number[]} value
 */
export function rectToBox(value) {
  const parts = Array.isArray(value) ? value : String(value).split(',').map((s) => Number(s.trim()));
  if (parts.length !== 4 || !parts.every(Number.isFinite) || !(parts[2] > 0) || !(parts[3] > 0)) {
    throw new AgentError('QRY-001', `rect must be "x,y,w,h" (top-left corner, then width and height, both > 0), got ${asciiSafe(JSON.stringify(value))}`, {
      where: { kind: 'param', name: 'rect' },
      hint: 'x,y,w,h example: --rect=-300,-300,200,200 is the box x -300..-100, y -300..-100 (a negative first number needs the = form). For two corners use --bbox minX,minY,maxX,maxY',
    });
  }
  return [parts[0], parts[1], parts[0] + parts[2], parts[1] + parts[3]];
}

/**
 * Resolves the two ways to give a box: `--bbox minX,minY,maxX,maxY` (corners) and `--rect x,y,w,h` (corner + size, like
 * `preview --crop`). They are mutually exclusive; `--rect` is turned into the corner form every query function takes.
 * @returns {{ args: Record<string, any>, hint: import('../kernel/diagnostics.js').Diagnostic[] }}
 */
function resolveBox(ctx, args) {
  if (args.rect !== undefined && args.bbox !== undefined) {
    throw new AgentError('QRY-001', 'give either --rect or --bbox, not both', { where: { kind: 'param', name: 'rect' }, hint: '--bbox is minX,minY,maxX,maxY (two corners); --rect is x,y,w,h (corner and size, like preview --crop)' });
  }
  if (args.rect !== undefined) return { args: { ...args, bbox: rectToBox(args.rect).join(',') }, hint: [] };
  if (args.bbox === undefined) return { args, hint: [] };
  return { args, hint: bboxHint(ctx, args.bbox) };
}

/**
 * QRY-105: a --bbox that was probably written as x,y,w,h. Both readings are valid numbers for many boxes, so the query answers for
 * the corner reading (as documented) and says which box that was. Suspicious are (1) a "square" `a,a,c,c` with a negative corner whose
 * second pair is not its mirror: a square at (a,a) of size c is the habit; (2) a corner box under 5% of the territory in both
 * directions whose numbers look like a position + size.
 */
function bboxHint(ctx, value) {
  const parts = Array.isArray(value) ? value : String(value).split(',').map((s) => Number(s.trim()));
  if (parts.length !== 4 || !parts.every(Number.isFinite) || parts[2] <= parts[0] || parts[3] <= parts[1]) return []; // parseBbox reports it
  const [a, b, c, d] = parts;
  const w = c - a, h = d - b;
  const square = a === b && c === d && a < 0 && c > 0 && c !== -a;
  const b4 = ctx.territory?.bounds;
  const tiny = b4 ? w < 0.05 * (b4.maxX - b4.minX) && h < 0.05 * (b4.maxY - b4.minY) && c > a && d > b && c > 0 && d > 0 : false;
  if (!square && !tiny) return [];
  const asRect = `x ${a}..${a + c}, y ${b}..${b + d}`;
  return [
    diag('QRY-105', `--bbox is minX,minY,maxX,maxY (two corners), not x,y,w,h: it was read as the box x ${a}..${c}, y ${b}..${d} (${w} x ${h} units). If ${a},${b},${c},${d} meant x,y,w,h, that is the box ${asRect}: ask with --rect=${a},${b},${c},${d}`, {
      where: { kind: 'param', name: 'bbox' },
      hint: '--rect x,y,w,h takes the form preview --crop uses; --bbox takes two corners',
    }),
  ];
}

/** The `within` region of free/empty from the flags: --name/--id (a zone), --bbox, else the whole walkable area. */
function withinFrom(args) {
  if (args.name !== undefined || args.id !== undefined) return { zone: args.id !== undefined ? { id: args.id } : args.name };
  if (args.bbox !== undefined) {
    const b = parseBbox(args.bbox);
    return { bbox: [b.minX, b.minY, b.maxX, b.maxY] };
  }
  return undefined;
}

/**
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {string} what one of QUERY_WHATS
 * @param {Record<string, any>} args the command's flags (x, y, x2, y2, r, id, name, kind, like, bbox, rect, limit, offset, count, spacing, cell, anywhere, noClamp, batch, staleOf); `palette` / `decor`: the ground palette / the decor registry (or its file) that the query of that name reads, not flags
 * @returns {{ result: object, diagnostics: import('../kernel/diagnostics.js').Diagnostic[], summary: object }}
 */
export function runQuery(ctx, what, args = {}) {
  if (!QUERY_WHATS.includes(what)) throw new AgentError('QRY-001', `unknown query ${asciiSafe(JSON.stringify(what))}`, { where: { kind: 'param', name: 'what' }, hint: `one of: ${QUERY_WHATS.join(', ')}` });
  const boxed = resolveBox(ctx, args);
  const out = answer(ctx, what, boxed.args);
  out.diagnostics.unshift(...boxed.hint);
  return { ...out, summary: querySummary(what, out.result, out.diagnostics) };
}

function answer(ctx, what, args) {
  const diagnostics = [];
  switch (what) {
    case 'summary':
      return { result: { what, ...summary(ctx) }, diagnostics };
    case 'names':
      return { result: { what, ...names(ctx) }, diagnostics };
    case 'list': {
      const limit = args.limit ?? 200, offset = args.offset ?? 0;
      const res = list(ctx, { kind: args.kind ?? 'all', nameLike: args.like, bbox: args.bbox, limit, offset });
      if (res.total > offset + limit) diagnostics.push(diag('QRY-103', `${res.total} objects match, showing ${res.items.length} (offset ${offset}); use --limit / --offset for more`));
      return { result: { what, ...res }, diagnostics };
    }
    case 'at':
      needs(what, args, ['x', 'y']);
      return { result: { what, ...at(ctx, { x: args.x, y: args.y, radius: args.r ?? 20 }) }, diagnostics };
    case 'nearest':
      needs(what, args, ['x', 'y']);
      return { result: { what, ...nearest(ctx, { x: args.x, y: args.y, what: args.kind, nameLike: args.like, limit: args.limit ?? 3, maxDistance: args.r }) }, diagnostics };
    case 'measure': {
      const res = measure(ctx, { id: args.id, name: args.name });
      if (res.matches > 1) diagnostics.push(diag('QRY-104', `${res.matches} objects are named ${asciiSafe(JSON.stringify(args.name))}; all are listed (the server would use the first zone / point with that name)`));
      return { result: { what, ...res }, diagnostics };
    }
    case 'free': {
      const res = findFreePositions(ctx, { within: withinFrom(args), radius: args.r ?? 20, count: args.count ?? 1, spacing: args.spacing, mustBeReachable: args.anywhere !== true, cell: args.cell });
      return { result: { what, ...res }, diagnostics };
    }
    case 'empty': {
      const res = largestEmptyCircle(ctx, { within: withinFrom(args), cell: args.cell });
      return { result: { what, found: res !== null, ...(res ?? {}) }, diagnostics };
    }
    case 'los':
      needs(what, args, ['x', 'y', 'x2', 'y2']);
      return { result: { what, ...lineOfSight(ctx, { x: args.x, y: args.y }, { x: args.x2, y: args.y2 }) }, diagnostics };
    case 'path': {
      needs(what, args, ['x', 'y', 'x2', 'y2']);
      const res = path(ctx, { x: args.x, y: args.y }, { x: args.x2, y: args.y2 }, { clamp: args.noClamp !== true });
      for (const [end, c] of Object.entries(res.clamped)) if (c.moved) diagnostics.push(diag('QRY-101', `the ${end === 'from' ? 'start' : 'end'} point was ${c.distance} units off walkable ground and was moved to the nearest walkable point`));
      if (res.reachable && res.exact === false) diagnostics.push(diag('QRY-102', 'the exact path search hit its cap; the length is a raster approximation and no waypoints are given'));
      return { result: { what, ...res }, diagnostics };
    }
    case 'field':
      return { result: { what, ...queryField(ctx, { x: args.x, y: args.y, cell: args.cell ?? 25 }) }, diagnostics };
    case 'tags': {
      const limit = args.limit ?? 200, offset = args.offset ?? 0;
      const res = tags(ctx, { nameLike: args.like, batch: args.batch, staleOf: args.staleOf, limit, offset, tree: args.tree === true });
      if (res.total > offset + limit) diagnostics.push(diag('QRY-103', `${res.total} features match, showing ${res.tags.length} (offset ${offset}); use --limit / --offset for more`));
      return { result: { what, ...res }, diagnostics };
    }
    case 'palette':
      return { result: { what, ...palette(ctx, { registry: args.palette }) }, diagnostics };
    case 'decor':
      return { result: { what, ...decor(ctx, { registry: args.decor }) }, diagnostics };
    default:
      throw new AgentError('QRY-001', `unknown query ${asciiSafe(JSON.stringify(what))}`, { where: { kind: 'param', name: 'what' }, hint: `one of: ${QUERY_WHATS.join(', ')}` });
  }
}

// ---- the small summary every query returns next to its result ------------------------------------------------------------

const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : v);
const pt = (p) => (p ? `${Math.round(p.x)},${Math.round(p.y)}` : null);
const box = (b) => (b ? `${b.minX},${b.minY}..${b.maxX},${b.maxY}` : null);
const label = (o) => `${o.kind}${o.name ? ` "${o.name}"` : ''}`;
/** The vegetation blocks (`forests`, `bushes`) of a summary result that has them, in the order of the table. */
const vegetationBlocks = (r) => Object.fromEntries(Object.values(VEGETATION_KINDS).filter((row) => r[row.key]).map((row) => [row.key, r[row.key]]));
/** What the `measure` summary says about a vegetation polygon (its `forest` / `bushes` block): the width, and for a forest whether trees are drawn, for a thicket whether it blocks. */
function vegetationSummary(o) {
  const row = Object.values(VEGETATION_KINDS).find((v) => o[v.word]);
  if (!row) return {};
  const f = o[row.word];
  return row.kind === FOREST_KIND ? { widthEstimate: f.widthEstimate, drawsTrees: f.drawsTrees } : { widthEstimate: f.widthEstimate, blocksWalking: f.blocksWalking, blocksShots: f.blocksShots };
}

/**
 * The few numbers an agent asks a query for, in at most ~2 KB (fitSummary), so that it never has to open out/last-result.json to
 * answer "what did it say". `diagnostics` contribute the number of QRY warnings.
 * @param {string} what
 * @param {any} r the result of the query
 * @param {import('../kernel/diagnostics.js').Diagnostic[]} diagnostics
 */
export function querySummary(what, r, diagnostics = []) {
  const warnings = diagnostics.filter((d) => d.level !== 'info').map((d) => d.code);
  let s;
  switch (what) {
    case 'summary':
      s = { mapId: r.mapId, territory: r.territory?.spec ?? null, counts: r.counts, ...vegetationBlocks(r), walkablePct: r.walkable?.pctOfTerritory ?? null, coverPct: r.obstacles?.coverPct ?? null, spawn: r.spawn ? `${r.spawn.x},${r.spawn.y}` : null };
      break;
    case 'names':
      s = { zones: r.counts.zones, points: r.counts.points, duplicates: r.duplicates, zoneNames: r.zones.slice(0, 12).map((z) => `${z.name} (${z.x},${z.y})`), pointNames: r.points.slice(0, 12).map((p) => `${p.name} (${p.x},${p.y})`) };
      break;
    case 'list':
      s = { total: r.total, shown: r.items.length, offset: r.offset, counts: r.counts, ...(r.facets.obstacleKinds ? { obstacleKinds: r.facets.obstacleKinds } : {}), first: r.items.slice(0, 8).map((i) => `${label(i)}${['rect', 'polygon', 'grid'].includes(i.kind) && i.subkind ? ` [${i.subkind}]` : ''} ${String(i.id).slice(0, 8)}${i.bbox ? ` ${box(i.bbox)}` : ''}`) };
      break;
    case 'at':
      s = { point: pt(r.point), inTerritory: r.inTerritory, walkable: r.walkable, reachableFromSpawn: r.reachableFromSpawn, inObstacle: r.inObstacle, distToWalkableBoundary: r.distToWalkableBoundary, distToTerritoryEdge: r.distToTerritoryEdge, nearestTerritoryEdge: pt(r.nearestTerritoryEdge), zones: r.zones.map((z) => z.name), points: r.points.slice(0, 4).map((p) => `${p.name} ${p.distance}`), ...(r.decor ? { decor: r.decor.map((d) => d.type), decorNear: r.decorNear.length } : {}) };
      break;
    case 'nearest':
      s = { total: r.total, results: r.results.slice(0, 5).map((n) => `${label(n)} ${n.distance}${n.inside ? ' (inside)' : ''}`) };
      break;
    case 'measure':
      s = { matches: r.matches, objects: r.objects.slice(0, 3).map((o) => ({ what: label(o), area: o.area, bbox: box(o.bbox), walkableFraction: o.walkableFraction, reachableFraction: o.reachableFraction, ...(o.obstacleKind ? { obstacleKind: o.obstacleKind } : {}), ...vegetationSummary(o) })) };
      break;
    case 'free':
      s = { found: r.found, requested: r.requested, exhausted: r.exhausted, region: r.region, positions: (r.positions ?? []).slice(0, 8).map((p) => `${p.x},${p.y} (clearance ${p.clearance})`) };
      break;
    case 'empty':
      s = r.found ? { found: true, center: pt(r.center), radius: r.radius, limitedBy: r.limitedBy } : { found: false };
      break;
    case 'los':
      s = { movementClear: r.movementClear, sightClear: r.sightClear, distance: r.distance, firstMovementBlock: pt(r.firstMovementBlock), firstSightBlock: pt(r.firstSightBlock) };
      break;
    case 'path':
      s = { reachable: r.reachable, length: r.length, detourRatio: r.detourRatio, waypoints: (r.waypoints ?? []).length, exact: r.exact, reason: r.reason ?? null };
      break;
    case 'field':
      s = { from: pt(r.from), cell: r.cell, reachableFraction: r.reachableFraction, maxDistance: r.maxDistance, maxSeconds: r.maxSeconds, farthest: pt(r.farthest), unreachableRegions: r.unreachableRegionCount, firstRegions: r.unreachableRegions.slice(0, 3).map((g) => `${g.cells} cells at ${box(g.bbox)}`), rasterGapsBridged: r.bridged?.regions ?? 0 };
      break;
    case 'tags':
      s = { total: r.total, otherGroups: r.otherGroups, batches: r.batches, ...(r.staleOf ? { staleOf: r.staleOf } : {}), first: r.tree ? treeLines(r.tree).slice(0, 12) : r.tags.slice(0, 12).map((t) => `${t.tag} (${t.shapes} ${Object.keys(t.kinds).join('/')}) ${t.op ?? '?'} rev ${t.rev ?? '?'}`) };
      break;
    case 'palette':
      s = { colors: r.counts.colors, ids: r.colors.map((c) => c.id), usedPaletteColors: r.usage.withPaletteColor, otherColors: r.usage.otherColor };
      break;
    case 'decor':
      s = { groups: r.counts.groups, types: r.counts.types, ids: r.groups.flatMap((g) => g.types.map((t) => t.id)), used: r.usage.decor, stopWalking: r.usage.stopWalking, ...(r.usage.unknown.length > 0 ? { unknown: r.usage.unknown.map((u) => `${u.type} x${u.objects}`) } : {}) };
      break;
    default:
      s = {};
  }
  return fitSummary({ what, ...s, ...(warnings.length > 0 ? { warnings } : {}) });
}
