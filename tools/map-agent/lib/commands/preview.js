// `preview <map>`: a PNG picture of the map (whole territory, a detail window, a contact sheet, or a before/after
// diff) plus a plain-text summary and a JSON sidecar. Read-only for the map: it only writes the picture and its
// sidecar (through kernel/fsStore.js) into work/<map>/preview/ or to --out.
//
// The agent opens the PNG with the Read tool and reasons with the text summary / sidecar (pixel <-> world transform,
// numbered marker table, legend, warnings). `publish` calls this with only { map, out } to produce the final
// render, so every other option has a default.
//
// `--with <batch.json>` renders the result of a DRY RUN of a batch on a clone of the working copy (ops/applyBatch.js, dryRun): no
// revision, no undo step, nothing written to map.json / meta.json / the journal.

import path from 'node:path';
import { AgentError } from '../kernel/errors.js';
import { asciiSafe, diag } from '../kernel/diagnostics.js';
import { sha256Hex } from '../kernel/hash.js';
import { findSpawn } from '../kernel/contract.js';
import * as fsx from '../kernel/fsStore.js';
import { encodePng } from '../bridge/editorBridge.js';
import { MAP_PARAM } from '../cli/params.js';
import { firstFindings, findingCounts } from '../cli/summary.js';
import '../preview/codes.js';
import { renderMapView } from '../preview/renderMapView.js';
import { renderSheet, renderBeforeAfter } from '../preview/sheet.js';
import { resolveLayers, DEFAULT_SIZES, LAYER_NAMES, LOOK_MODES } from '../preview/presets.js';
import { renderParchment } from '../preview/parchment.js';
import { GODOT_DEFAULT_EXE } from '../bake/godot.js';
import { resolveRefs, unionBox, padBox, atLeast, DEFAULT_MIN_SIZE } from '../preview/window.js';
import { diffModels, diffEntries, loadSnapshot, parseDiffKinds, filterDiff, DIFF_KIND_NAMES } from '../preview/diff.js';
import { contextFor } from '../validation/context.js';
import { runValidation } from '../validation/validate.js';
import { travelFieldOfContext } from '../validation/field.js';
import { describeView, viewLabel, DEFAULT_MARKER_LINES } from '../preview/describe.js';
import { describeSheet, MAX_DETAIL_WINDOWS } from '../preview/sheet.js';
import { readBatchFile } from '../ops/batch.js';
import { applyBatch } from '../ops/applyBatch.js';
import { decorFileForContext } from '../decor/registry.js';
import { fitSummary } from '../query/summary.js';

/** The printed text summary is cut at this many characters (the envelope truncates at 20k); the sidecar has it all. */
const MAX_SUMMARY_CHARS = 9000;

function invalid(message, hint) {
  return new AgentError('PRV-001', message, { where: { kind: 'param' }, hint });
}

/** "a,b,c" -> [a,b,c] numbers, exactly `count` of them. */
function numbers(text, count, flag, example) {
  const parts = String(text).split(',').map((s) => s.trim());
  const values = parts.map(Number);
  if (parts.length !== count || parts.some((p) => p === '') || !values.every(Number.isFinite)) {
    throw invalid(`--${flag} needs ${count} comma separated numbers, got ${asciiSafe(JSON.stringify(text))}`, `example: --${flag} ${example}`);
  }
  return values;
}

function gridOption(text) {
  const g = String(text ?? 'auto').trim().toLowerCase();
  if (g === 'auto' || g === 'off') return g;
  if (/^\d+(\.\d+)?$/.test(g) && Number(g) > 0) return Number(g);
  throw invalid(`--grid must be auto, off or a step in world units, got ${asciiSafe(JSON.stringify(text))}`, 'example: --grid 250');
}

function explicitWindow(args) {
  if (args.crop !== undefined && args.center !== undefined) throw invalid('give either --crop or --center, not both');
  if (args.crop !== undefined) {
    const [x, y, w, h] = numbers(args.crop, 4, 'crop', '0,0,800,600');
    return { kind: 'crop', x, y, w, h };
  }
  if (args.center !== undefined) {
    const [x, y] = numbers(args.center, 2, 'center', '0,0');
    return { kind: 'center', x, y, zoom: args.zoom ?? 1 };
  }
  if (args.zoom !== undefined) throw invalid('--zoom needs --center', 'example: --center 0,0 --zoom 1.5 (pixels per world unit)');
  if ((args.around ?? []).length > 0) return { kind: 'around', refs: args.around };
  return null;
}

/** `--windows "x,y,w,h;x,y,w,h"` -> the detail windows of a contact sheet (crop specs, same rectangle form as --crop). */
function sheetWindows(args, view) {
  if (args.windows === undefined) return undefined;
  if (view !== 'sheet') throw invalid('--windows needs --view sheet (it lists the detail windows of a contact sheet)', 'example: preview <map> --view sheet --windows "0,0,800,600;1000,-500,900,900"');
  const specs = String(args.windows).split(';').map((s) => s.trim()).filter(Boolean);
  if (specs.length === 0 || specs.length > MAX_DETAIL_WINDOWS) {
    throw invalid(`--windows needs 1 to ${MAX_DETAIL_WINDOWS} rectangles separated by ";", got ${specs.length}`, 'each one is x,y,w,h (top-left corner, size) like --crop; a negative first number needs the = form: --windows="-500,-300,1000,600;0,0,800,600"');
  }
  return specs.map((text) => {
    const [x, y, w, h] = numbers(text, 4, 'windows', '"0,0,800,600;1000,-500,900,900"');
    if (!(w > 0) || !(h > 0)) throw invalid(`--windows: width and height must be positive in ${asciiSafe(JSON.stringify(text))}`, 'each rectangle is x,y,w,h');
    return { kind: 'crop', x, y, w, h };
  });
}

/** Window of a detail view that was given none: around the highlight, else around the diff's changes, else Spawn. */
function defaultDetailWindow(model, args, diff) {
  if ((args.highlight ?? []).length > 0 && resolveRefs(model, args.highlight).shapes.length > 0) return { spec: { kind: 'around', refs: args.highlight }, why: 'around the highlighted shapes' };
  if (diff) {
    let box = null;
    for (const e of diffEntries(diff)) if (e.bbox) box = unionBox(box, e.bbox);
    if (box) return { spec: { kind: 'bbox', bbox: atLeast(padBox(box, 0.25), DEFAULT_MIN_SIZE) }, why: 'around the changes of the diff' };
  }
  const spawn = findSpawn(model);
  if (spawn) return { spec: { kind: 'center', x: spawn.x, y: spawn.y, zoom: 1 }, why: 'centred on Spawn at 1 px per unit' };
  return { spec: { kind: 'territory' }, why: 'the whole territory (the map has no Spawn point)' };
}

function cutSummary(lines, sidecarPath) {
  let total = 0;
  const kept = [];
  for (const line of lines) {
    if (total + line.length + 1 > MAX_SUMMARY_CHARS) {
      kept.push(`... ${lines.length - kept.length} more line(s); the full text is in ${sidecarPath} ("text")`);
      break;
    }
    total += line.length + 1;
    kept.push(line);
  }
  return kept;
}

const fmt = (n) => String(Math.round(n));
const boxText = (b) => `x ${fmt(b.minX)}..${fmt(b.maxX)}, y ${fmt(b.minY)}..${fmt(b.maxY)}`;

/**
 * The small inline summary of a render: where the PNG is, what is in view, what the diff / dry run says, the first warnings.
 */
function renderSummary({ result, diagnostics, pngPath, sidecarPath, dryRun, hints, lookPng }) {
  const sidecar = result.sidecar;
  const sheet = sidecar.kind === 'sheet';
  const first = sheet ? sidecar.panels[0].sidecar : sidecar;
  const diff = first.diff ?? sidecar.panels?.map((p) => p.sidecar.diff).find(Boolean) ?? null;
  const drawn = first.layers.filter((l) => l.drawn).map((l) => l.name);
  const warnings = diagnostics.filter((d) => d.level !== 'info');
  return fitSummary({
    png: pngPath,
    sidecar: sidecarPath,
    ...(lookPng ? { lookPng: lookPng.path } : {}),
    size: `${result.width}x${result.height}`,
    view: sheet ? `sheet (${sidecar.panels.length} panels)` : viewLabel(sidecar),
    window: sheet ? sidecar.panels.map((p) => `${p.caption.split(':')[0]}: ${boxText(p.sidecar.transform.worldBBox)}`) : boxText(sidecar.transform.worldBBox),
    ...(dryRun ? { dryRun } : {}),
    inView: Object.fromEntries(Object.entries(first.inView).filter(([, n]) => n > 0)),
    layers: drawn.join(','),
    ...(diff ? { diff: { vs: diff.description, ...diff.counts, groups: diff.groups?.length ?? 0, style: diff.style, ...(diff.filteredKinds ? { kinds: diff.filteredKinds } : {}) } } : {}),
    warnings: warnings.slice(0, 6).map((d) => ({ code: d.code, message: d.message.length > 110 ? `${d.message.slice(0, 107)}...` : d.message, ...(d.count !== undefined ? { count: d.count } : {}) })),
    moreWarnings: Math.max(0, warnings.length - 6),
    ...(hints.length > 0 ? { hints } : {}),
  }, { keep: ['png', 'sidecar', 'size', 'view'] });
}

/** @type {import('./_registry.js').Command} */
export default {
  name: 'preview',
  summary: 'Render a PNG of the map (overview, detail window, contact sheet or before/after diff, optionally of a batch dry run) with a text summary and a JSON sidecar.',
  params: {
    map: MAP_PARAM,
    out: { type: 'string', description: 'Write the PNG exactly here (absolute path; its sidecar goes next to it as <name>.json). Default: <work>/<map>/preview/<name>.png.' },
    name: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$', description: 'File stem of the default output (default: the view name, "diff" for a diff, "dryrun" for --with).' },
    view: { type: 'string', enum: ['overview', 'detail', 'sheet'], default: 'overview', description: 'overview = whole territory (~1400 px); detail = a window (~1100 px; around --highlight / the diff / Spawn when none is given); sheet = overview + up to 3 detail windows in one image (<= 2000 px).' },
    crop: { type: 'string', description: 'World rectangle to show: "x,y,w,h" = top-left corner, then width and height (NOT two corners: query --bbox is minX,minY,maxX,maxY; query --rect is x,y,w,h like this). A value starting with a minus sign needs the = form: --crop=-500,-300,1000,600.' },
    center: { type: 'string', description: 'World point to centre the window on: "x,y" (with --zoom). Negative first number: --center=-100,50.' },
    zoom: { type: 'number', min: 0.001, max: 200, description: 'With --center: pixels per world unit (1 = 1 px per unit; default 1).' },
    around: { type: 'array', items: { type: 'string' }, description: 'Frame the shapes with these ids or exact names (repeat the flag); at least 600 units wide.' },
    size: { type: 'integer', min: 200, max: 2000, description: 'Long edge of the image in pixels (default 1400 overview / 1100 detail / 2000 sheet; viewers downscale above ~1600-2000).' },
    layers: { type: 'array', items: { type: 'string' }, description: `Edit the default layer set: comma list, plain name adds, "no-name" removes ("navmesh,heat,no-grid"). Layers: ${LAYER_NAMES.join(', ')}; all / none reset it.` },
    labels: { type: 'string', enum: ['auto', 'names', 'numbers', 'none'], default: 'auto', description: 'auto = names where they fit (numbers when crowded); numbers = stable marker numbers; none = dots only. Full names are always in the sidecar.' },
    grid: { type: 'string', default: 'auto', description: 'Coordinate grid: auto, off, or a step in world units (e.g. 250).' },
    look: { type: 'string', enum: LOOK_MODES, default: 'auto', description: 'The parchment look (the client has one look, and a map without a `look` is parchment). auto and schematic = the schematic look layers (masses by height with shadows, holes cut out, h450 / d-100 labels) instead of the raw obstacles layer; parchment = the schematic picture PLUS the real Godot render of the map as an extra picture <name>.look.png (look.png without --name; opens a window, about 5-20 s; needs Godot: PRV-118 when it is missing, PRV-119 when the run fails).' },
    godot: { type: 'string', description: `With --look parchment: the Godot console executable (default: env MAP_AGENT_GODOT, env GODOT, ${GODOT_DEFAULT_EXE}, godot on PATH).` },
    obstacles: { type: 'string', enum: ['raw', 'client', 'both'], default: 'raw', description: 'raw = the union of the raw obstacles as drawn (the barriers layer marks the ones you can walk or shoot through); client = the saved bakedObstacles (compiled into client.json, but no client reads them: the client draws the plain obstacles); both = client look + raw outlines.' },
    zoneTint: { type: 'number', min: 0, max: 1, description: 'Fill strength of the zone tint (default 0.16; 0 = zone outlines only, so the ground under a camp stays visible).' },
    heat: { type: 'boolean', description: 'Add the travel-distance layer from Spawn (needs lib/validation/field.js).' },
    heatFrom: { type: 'string', description: 'Origin of the travel-distance layer: "x,y" (default: the Spawn point). Negative first number: --heat-from=-100,50.' },
    highlight: { type: 'array', items: { type: 'string' }, description: 'Outline these shapes (ids or exact names) in yellow; repeat the flag.' },
    diff: { type: 'string', description: 'Compare with an earlier state: a revision number, a history hash prefix, "previous", "published" or "current" (the working copy as it is: with --with, what the dry run would change). Marks added (+n), removed (-n) and changed (~n) shapes; 8 or more like changes share one plate (+x45).' },
    diffStyle: { type: 'string', enum: ['overlay', 'outline', 'side'], default: 'overlay', description: 'overlay = translucent fills + outlines on the current state; outline = outlines only, nothing filled (the colours stay visible); side = before | after panels of the same window.' },
    diffKinds: { type: 'string', description: `Only mark these shape kinds in the diff (comma list: ${DIFF_KIND_NAMES.join(', ')}), e.g. --diff-kinds polygon,zone. Needs --diff.` },
    windows: { type: 'string', description: 'With --view sheet: the detail windows as "x,y,w,h;x,y,w,h" (up to 3, top-left corner and size like --crop) instead of the automatic ones (which cluster the diff changes). Negative first number: --windows="-500,-300,1000,600;0,0,800,600".' },
    with: { type: 'string', description: 'Path of a batch file: render the result of a DRY RUN of it on a clone of the working copy. Nothing is committed (no revision, no undo step, map.json / meta.json / journal untouched). Combine with --diff current (or previous, published ...) to mark what it changes.' },
  },
  mutates: false,
  async run(ctx, args) {
    const doc = ctx.doc;
    const territory = ctx.territory;
    const diagnostics = [];
    const hints = [];
    const view = args.view;

    // ---- the state to draw: the working copy, or the dry-run result of a batch on a clone of it ------------------------------
    let model = doc.model;
    let extras = doc.extras;
    let dryRun = null;
    if (args.with !== undefined) {
      const batchFile = path.resolve(ctx.cwd, args.with);
      const loaded = readBatchFile(batchFile, { expectedMap: ctx.map });
      if (!loaded.ok) return { ok: false, diagnostics: loaded.diagnostics };
      const { error: territoryError } = ctx.tryTerritory();
      // a read-only facade of the document: serialize / rev / hash and nothing that could commit
      const facade = { serialize: () => doc.serialize(), rev: doc.rev, hash: doc.hash };
      const applied = applyBatch({ doc: facade, batch: loaded.batch, territory, territoryError, dryRun: true, log: ctx.log, decorRegistry: decorFileForContext(ctx) });
      if (!applied.ok) return { ok: false, diagnostics: applied.diagnostics };
      model = applied.outcome.model;
      extras = applied.outcome.extras;
      const counts = applied.outcome.diff.counts;
      const batchDiagnostics = applied.diagnostics.map((d) => ({ ...d, message: `dry run: ${d.message}` }));
      dryRun = {
        batch: loaded.batch.label !== '' ? loaded.batch.label : path.basename(batchFile),
        ops: loaded.batch.ops.length,
        wouldChange: applied.changed,
        created: counts.created,
        changed: counts.changed,
        deleted: counts.deleted,
        baseRev: doc.rev,
        committed: false,
        findings: findingCounts(batchDiagnostics),
        first: firstFindings(batchDiagnostics, 4),
      };
      diagnostics.push(diag('PRV-116', `dry-run: this picture is the result of batch ${JSON.stringify(dryRun.batch)} (${dryRun.ops} op(s): ${counts.created} created, ${counts.changed} changed, ${counts.deleted} deleted) on a clone of rev ${doc.rev}; nothing was committed`, { where: { kind: 'batch' }, hint: 'apply the batch to keep it, or edit it and render again' }), ...batchDiagnostics);
    }

    // ---- options -------------------------------------------------------------------------------------
    const lookMode = args.look ?? 'auto';
    // every map is drawn in the one (parchment) look, so the schematic look layer replaces the raw obstacles layer whatever `--look` says and whether or not the map states a `look`
    const layers = resolveLayers(view, args.layers, { obstacles: args.obstacles, look: true });
    if (args.heat) layers.add('heat');
    const grid = gridOption(args.grid);
    const size = args.size ?? DEFAULT_SIZES[view];
    const windows = sheetWindows(args, view);
    if (args.diffKinds !== undefined && args.diff === undefined) throw invalid('--diff-kinds needs --diff', 'example: preview <map> --diff previous --diff-kinds polygon,zone');
    const kinds = args.diffKinds !== undefined ? parseDiffKinds(args.diffKinds) : null;

    // ---- the older state of a diff -----------------------------------------------------------------------
    let base = null;
    if (args.diff !== undefined) {
      const snapshot = loadSnapshot(doc, args.diff, { sharedMapFile: ctx.sharedPaths.map });
      let diff = diffModels(snapshot.model, model);
      if (kinds) diff = filterDiff(diff, kinds);
      base = { model: snapshot.model, diff, description: snapshot.description };
      if (diff.identical) diagnostics.push(diag('PRV-113', `diff-identical: the ${dryRun ? 'dry-run result' : 'current state'} has no shape differences from ${snapshot.description}${kinds ? ` (kinds: ${[...diff.filteredKinds].join(', ')})` : ''}`, { where: { kind: 'map' } }));
    }

    // ---- the window --------------------------------------------------------------------------------------
    let window = explicitWindow(args);
    if (!window) {
      if (view === 'detail') {
        const d = defaultDetailWindow(model, args, base?.diff);
        window = d.spec;
        diagnostics.push(diag('PRV-108', `window-defaulted: detail view without a window, showing ${d.why}`, { where: { kind: 'param' }, hint: 'give --crop x,y,w,h, --center x,y --zoom z or --around <id|name>' }));
      } else {
        window = { kind: 'territory' };
      }
    }

    // ---- optional inputs of other tracks (computed on the state that is drawn) ----------------------------------
    let heat;
    let heatError;
    if (layers.has('heat')) {
      try {
        const from = args.heatFrom !== undefined ? (([x, y]) => ({ x, y }))(numbers(args.heatFrom, 2, 'heat-from', '0,60')) : undefined;
        // the very context `validate` and `query` use (same content key): one bake, one reachability analysis
        heat = travelFieldOfContext(contextFor(model, territory, { extras, mapId: ctx.map, decorRegistry: decorFileForContext(ctx) }), from);
      } catch (err) {
        if (err instanceof AgentError) throw err;
        heatError = asciiSafe(err?.message ?? err);
      }
    }
    let issues;
    if (layers.has('issues')) {
      if (dryRun) {
        // the validate COMMAND reads the working copy: the dry-run result is validated through the library
        issues = runValidation(contextFor(model, territory, { extras, mapId: ctx.map, decorRegistry: decorFileForContext(ctx) }), {}).diagnostics;
      } else if (ctx.has('validate')) {
        const env = await ctx.invoke('validate', { map: ctx.map });
        issues = env.diagnostics ?? [];
      } else {
        layers.delete('issues');
        diagnostics.push(diag('PRV-114', 'issues-unavailable: the issues layer needs the validate command, which is not available', { where: { kind: 'param', name: 'layers' } }));
      }
    }

    // ---- render ------------------------------------------------------------------------------------------
    const opts = {
      layers,
      labels: args.labels,
      grid,
      obstacles: args.obstacles,
      zoneTint: args.zoneTint,
      highlight: args.highlight ?? [],
      heat,
      heatError,
      diagnostics: issues,
      decorRegistry: decorFileForContext(ctx),
      diff: base ? { diff: base.diff, before: base.model, description: base.description, style: args.diffStyle === 'outline' ? 'outline' : 'overlay' } : undefined,
      info: { rev: doc.rev, hash: doc.hash, ...(dryRun ? { dryRun: true } : {}) },
      window,
      size,
      ...(windows ? { windows } : {}),
    };
    let result;
    if (view === 'sheet') result = renderSheet(model, territory, opts);
    else if (base && args.diffStyle === 'side') result = renderBeforeAfter(model, territory, base, { ...opts, view });
    else result = renderMapView(model, territory, { ...opts, view });
    diagnostics.push(...result.diagnostics);
    if (dryRun) result.sidecar.dryRun = dryRun;

    // ---- hints for the agent -------------------------------------------------------------------------------
    const firstView = result.sidecar.kind === 'sheet' ? result.sidecar.panels[0].sidecar : result.sidecar;
    if (firstView.zones?.tintsGround) hints.push('zone tint covers the ground under the zones: --zone-tint 0 (outlines only) or --layers no-zones shows the plain ground');
    if (firstView.diff?.groups?.length > 0) hints.push('like diff entries share one plate (+xN / ~xN); --diff-kinds narrows the marks to some kinds');

    // ---- files ---------------------------------------------------------------------------------------------
    const stem = args.name ?? (dryRun ? 'dryrun' : base ? 'diff' : view);
    const pngPath = args.out !== undefined ? path.resolve(ctx.cwd, args.out) : path.join(ctx.paths.preview, `${stem}.png`);
    const sidecarPath = /\.png$/i.test(pngPath) ? `${pngPath.slice(0, -4)}.json` : `${pngPath}.json`;
    // ---- --look parchment: the real Godot render as an extra picture next to the schematic one (never an error: Godot missing is PRV-118, a failed run PRV-119) ----
    let lookPng = null;
    if (lookMode === 'parchment') {
      const before = diagnostics.length;
      const lookPath = args.out !== undefined ? `${/.png$/i.test(pngPath) ? pngPath.slice(0, -4) : pngPath}.look.png` : path.join(ctx.paths.preview, args.name !== undefined ? `${stem}.look.png` : 'look.png');
      const t0 = result.sidecar.kind === 'sheet' ? null : result.sidecar.transform.worldBBox;
      const explicit = t0 !== null && !['territory', 'content'].includes(result.sidecar.view.window);
      const r2 = (v) => Math.round(v * 100) / 100;
      const region = explicit ? { x: r2(t0.minX), y: r2(t0.minY), w: r2(t0.maxX - t0.minX), h: r2(t0.maxY - t0.minY) } : null;
      const rendered = await renderParchment({ model, polygons: territory.polygons, mapId: ctx.map, outFile: lookPath, decorRegistry: decorFileForContext(ctx), region, godot: args.godot, env: ctx.env, log: ctx.log });
      if (rendered.status === 'ok') {
        lookPng = { path: lookPath, bytes: rendered.bytes };
        result.sidecar.lookRender = { mode: 'parchment', status: 'ok', png: lookPath, seconds: rendered.seconds, godot: rendered.godot, ...(region ? { region } : {}) };
      } else if (rendered.status === 'missing') {
        diagnostics.push(diag('PRV-118', `godot-missing: ${rendered.message}; --look parchment shows the schematic look picture only`, { where: { kind: 'param', name: 'godot' }, hint: rendered.hint }));
        result.sidecar.lookRender = { mode: 'parchment', status: 'missing' };
      } else {
        diagnostics.push(diag('PRV-119', `parchment-failed: ${rendered.message}; the schematic look picture is all there is`, { where: { kind: 'param', name: 'look' }, hint: 'run it again, or run Godot by hand: godot --path clientGodot res://tools/map_overview.tscn -- --map=<id> --client-file=<the compiled client file> --out=<dir>' }));
        result.sidecar.lookRender = { mode: 'parchment', status: 'failed', ...(rendered.godot ? { godot: rendered.godot } : {}), log: rendered.tail ?? [] };
      }
      for (const d of diagnostics.slice(before)) result.sidecar.warnings?.push({ code: d.code, level: d.level, message: d.message, ...(d.hint ? { hint: d.hint } : {}) });
    }
    const png = encodePng(result.width, result.height, result.rgb);
    const text = result.sidecar.kind === 'sheet' ? describeSheet(result.sidecar, { sidecarPath }) : describeView(result.sidecar, { sidecarPath, maxMarkerLines: DEFAULT_MARKER_LINES });
    const sidecarFile = { ...result.sidecar, files: { png: pngPath, json: sidecarPath }, text };
    try {
      fsx.writeFileAtomic(pngPath, png);
      fsx.writeFileAtomic(sidecarPath, JSON.stringify(sidecarFile, null, 2));
    } catch (err) {
      throw new AgentError('PRV-005', `cannot write ${pngPath}: ${asciiSafe(err?.message ?? err)}`, { where: { kind: 'file', name: path.basename(pngPath) } });
    }

    const sidecar = result.sidecar;
    const t = sidecar.kind === 'sheet' ? sidecar.panels[0].sidecar.transform : sidecar.transform;
    return {
      result: {
        png: pngPath,
        sidecar: sidecarPath,
        width: result.width,
        height: result.height,
        bytes: png.length,
        rgbSha256: sidecar.image.rgbSha256,
        view: sidecar.kind === 'sheet' ? 'sheet' : sidecar.view.kind,
        window: sidecar.kind === 'sheet' ? sidecar.panels.map((p) => ({ panel: p.index, caption: p.caption, origin: p.origin, worldBBox: p.sidecar.transform.worldBBox })) : sidecar.transform.worldBBox,
        unitsPerPx: t.unitsPerPx,
        pixelToWorld: 'world = (pixel - innerRect.xy) / scale + originWorld  (see the sidecar transform; +y is down)',
        warnings: diagnostics.filter((d) => d.level !== 'info').length,
        ...(dryRun ? { dryRun } : {}),
        ...(result.sidecar.lookRender ? { lookRender: result.sidecar.lookRender } : {}),
        // the text summary, one string per line (the envelope's `summary` is the small object below)
        text: cutSummary(text, sidecarPath),
      },
      summary: renderSummary({ result, diagnostics, pngPath, sidecarPath, dryRun, hints, lookPng }),
      diagnostics,
      artifacts: [
        { kind: 'png', path: pngPath, bytes: png.length, sha256: sha256Hex(png), description: 'open it with the Read tool' },
        { kind: 'preview-json', path: sidecarPath, description: 'sidecar: transform, legend, markers, warnings, rgbSha256' },
        ...(lookPng ? [{ kind: 'look-png', path: lookPng.path, bytes: lookPng.bytes, description: 'the REAL Godot render of the map (parchment look); open it with the Read tool' }] : []),
      ],
    };
  },
};
