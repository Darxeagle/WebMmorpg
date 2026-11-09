// The plain-text summary of a view: what an agent reads NEXT TO the image (and instead of it when it cannot look).
// One string per line, ASCII only. Built from the sidecar alone, so it can be regenerated from the .json file.

import { asciiSafe } from '../kernel/diagnostics.js';

const fmt = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const num = (n, digits = 2) => String(Math.round(n * 10 ** digits) / 10 ** digits);

/** How many marker rows the summary lists before pointing at the sidecar. */
export const DEFAULT_MARKER_LINES = 40;

/** The first line of a picture made from a batch dry run: what it is, what it would change, that nothing was written. */
export function dryRunLine(d) {
  const findings = d.findings ? `; the batch's own findings: ${d.findings.error} error(s), ${d.findings.warn} warning(s), ${d.findings.info} info` : '';
  return `DRY RUN: this picture is the result of batch ${asciiSafe(JSON.stringify(d.batch))} (${d.ops} op(s): ${d.created} created, ${d.changed} changed, ${d.deleted} deleted) applied to a clone of rev ${d.baseRev}; nothing was committed (no revision, no undo step)${findings}.`;
}

/**
 * What to call the picture in the header line: the view kind, except that the default view (overview) drawn on an explicit window
 * (--crop / --center / --around / a rectangle) is a "window" picture, not an overview of the whole territory.
 */
export function viewLabel(sidecar) {
  const v = sidecar.view;
  if (v.kind === 'overview' && !['territory', 'content'].includes(v.window)) return 'window';
  return v.kind;
}

function layerList(sidecar) {
  const names = [];
  for (const l of sidecar.layers) {
    if (!l.drawn) continue;
    if (l.name === 'obstacles') names.push(`obstacles(${sidecar.obstacles?.mode ?? 'raw'})`);
    else if (l.name === 'grid') names.push(`grid(${sidecar.grid ? `${sidecar.grid.stepUnits} u` : 'off'})`);
    else if (l.name === 'points') names.push(`points(${sidecar.labels.used})`);
    else if (l.name === 'scale') names.push(`scale bar${sidecar.scaleBar ? ` ${fmt(sidecar.scaleBar.units)} u` : ''}`);
    else names.push(l.name);
  }
  return names.join(', ');
}

/**
 * @param {object} sidecar a view sidecar (renderMapView().sidecar)
 * @param {{ maxMarkerLines?: number, sidecarPath?: string }} [opts]
 * @returns {string[]}
 */
export function describeView(sidecar, { maxMarkerLines = DEFAULT_MARKER_LINES, sidecarPath } = {}) {
  const t = sidecar.transform;
  const w = t.worldBBox;
  const lines = [];
  if (sidecar.dryRun) lines.push(dryRunLine(sidecar.dryRun));
  const name = asciiSafe(sidecar.map.name ?? '');
  lines.push(
    `View: ${sidecar.map.mapId} "${name}" [${viewLabel(sidecar)}, ${sidecar.view.description}]  window x ${fmt(w.minX)}..${fmt(w.maxX)}, y ${fmt(w.minY)}..${fmt(w.maxY)} (${fmt(w.maxX - w.minX)} x ${fmt(w.maxY - w.minY)} u)  image ${sidecar.image.width}x${sidecar.image.height} px  1 px = ${num(t.unitsPerPx)} u`,
  );
  lines.push(`Layers: ${layerList(sidecar)}.`);
  lines.push(`Axes: +x right, +y DOWN. pixel = (world - (${num(t.originWorld.x, 1)}, ${num(t.originWorld.y, 1)})) * ${num(t.scale, 4)} + (${t.innerRect.x}, ${t.innerRect.y}); map window = ${t.innerRect.w}x${t.innerRect.h} px at (${t.innerRect.x}, ${t.innerRect.y}).`);
  const c = sidecar.inView;
  lines.push(`In view: ${c.colorZones} colorZones, ${c.roads} roads, ${c.rects} rects, ${c.polygons} polygons, ${c.grids} grids, ${c.zones} zones, ${c.points} points${c.decor !== undefined ? `, ${c.decor} decor` : ''}.`);
  if (sidecar.zones?.tintsGround) {
    lines.push(`Zones: ${sidecar.zones.inView} zone(s) in view tint the ground under them (fill alpha ${num(sidecar.zones.tint)}, colour by zone kind). To judge the ground itself use --zone-tint 0 (outlines only) or --layers no-zones.`);
  }
  const terr = sidecar.territory;
  lines.push(`Territory: ${terr.kind} ${terr.spec} (${terr.polygons} polygon(s), ${fmt(terr.areaUnits2)} u2), bounds x ${fmt(terr.bbox.minX)}..${fmt(terr.bbox.maxX)}, y ${fmt(terr.bbox.minY)}..${fmt(terr.bbox.maxY)}.`);
  const o = sidecar.obstacles;
  if (o) {
    lines.push(`Obstacles: drawn from ${o.drawnFrom} (${o.drawnPolygons} polygon(s) in view). Raw union: ${o.rawUnion.polygons} polygon(s), ${fmt(o.rawUnion.area)} u2. Saved bakedObstacles: ${o.savedBaked.polygons} polygon(s), ${fmt(o.savedBaked.area)} u2${o.stale ? (o.mode === 'raw' ? ' (STALE: run compile; this picture shows the raw obstacles, --obstacles client shows what players see)' : ' (STALE: run compile)') : ''}.`);
  }
  if (sidecar.barriers && sidecar.barriers.invisible + sidecar.barriers.shootThrough + (sidecar.barriers.passable ?? 0) > 0) {
    lines.push(`Barriers: ${sidecar.barriers.invisible} invisible obstacle(s) (never drawn in game; they stop walking, and shots too unless they are also shoot-through; a thin dashed cyan outline here with the ground showing through, absent in --obstacles client), ${sidecar.barriers.shootThrough} shoot-through (long dashes when visible; shots and sight pass, they still stop walking)${sidecar.barriers.passable ? ` and ${sidecar.barriers.passable} passable (dots; you can walk through them, shots are still stopped)` : ''}.`);
  }
  if (sidecar.forest && sidecar.forest.pieces > 0) {
    const f = sidecar.forest;
    lines.push(`Forest: ${f.pieces} massif(s) from ${f.polygons} Forest polygon(s), ${fmt(f.areaUnits2)} u2, ${f.inView} in view: a dark floor, a light green outline and crown discs on a simple grid. The discs are an APPROXIMATION that only shows where the polygon has body; the game client draws a forest as one calm wash with a thin outline and a long shadow. A forest blocks walking and shots.`);
  }
  if (sidecar.bushes && sidecar.bushes.pieces > 0) {
    const b = sidecar.bushes;
    lines.push(`Bushes: ${b.pieces} thicket(s) from ${b.polygons} Bushes polygon(s), ${fmt(b.areaUnits2)} u2, ${b.inView} in view: a light translucent tint, a pale outline and small discs on a simple grid. The discs are an APPROXIMATION that only shows where the polygon has body; the game client draws bushes as their ground patch (a calm tint, no line, no shadow). Bushes block nothing: you walk and shoot through them.`);
  }
  if (sidecar.look) {
    const l = sidecar.look;
    const drawn = sidecar.layers.find((x) => x.name === 'look')?.drawn === true;
    const h = l.heights.min === null ? 'no drawn mass' : `heights ${l.heights.min}..${l.heights.max} cm`;
    lines.push(`Look${l.mapLook ? ` "${asciiSafe(l.mapLook)}"` : ''}: ${l.masses} drawn mass(es) (${h}; ${l.drawnOnly} drawn-only), ${l.holes} hole(s), ${l.collisionOnly} collision-only obstacle(s) (invisible); drawn versus collision (Building, Wall, Fence) differ in ${l.mismatchPieces ?? 0} piece(s), ${fmt(l.mismatchArea)} u2${drawn ? ' (pink hatch with the lookdiff layer)' : ''}.${drawn ? ' Schematic: masses by height, shadows fall south-east, h450 = height cm, d-100 = hole floor depth cm; --look parchment renders the real client.' : ''}`);
  }
  if (sidecar.lookRender) {
    const r = sidecar.lookRender;
    lines.push(r.status === 'ok' ? `Parchment render: ${r.png} (the REAL Godot render of ${r.region ? 'the window' : 'the map'}, ${r.seconds} s; open it with the Read tool; the picture above is the schematic).` : `Parchment render: ${r.status === 'missing' ? 'Godot was not found' : 'the Godot run failed'}; only the schematic picture exists (see the warnings).`);
  }
  if (sidecar.decor && sidecar.decor.total > 0) {
    const d = sidecar.decor;
    lines.push(`Decor: ${d.total} object(s), ${d.inView} in view: ${d.solid} stop walking and shots (orange), ${d.shotsPass} stop walking only (yellow dashes), ${d.walkThrough} walk-through (mint dashes)${d.unknownType > 0 ? `, ${d.unknownType} of a type that is not in the registry (red)` : ''}. The outline is the footprint the compile uses; the dot is the foot point in the colour of the prop.`);
  }
  if (sidecar.unpainted) lines.push(`Ground: ${num(sidecar.unpainted.pctOfVisibleTerritory, 1)}% of the visible territory has no colorZone painted (the game shows its clear colour there).`);
  if (sidecar.heat) {
    const h = sidecar.heat;
    lines.push(`Heat: from (${h.from ? `${Math.round(h.from.x)}, ${Math.round(h.from.y)}` : '?'}), cell ${h.cell} u, farthest reachable ${fmt(h.maxDistUnits)} u = ${h.maxSeconds} s at ${h.speedUnitsPerSec} u/s; ${fmt(h.unreachableCells)} walkable cell(s) unreachable (${fmt(h.unreachableAreaUnits2)} u2).`);
  }
  if (sidecar.outside && sidecar.outside.outside + sidecar.outside.partial > 0) {
    lines.push(`Outside the territory: ${sidecar.outside.outside} shape(s) completely, ${sidecar.outside.partial} partly (of ${sidecar.outside.checked} checked; ground paint over the edge is not counted).`);
  }
  if (sidecar.skippedPolygons.length > 0) lines.push(`Ground the game will not draw: ${sidecar.skippedPolygons.map((s) => `${s.kind} ${s.name !== '' ? `"${asciiSafe(s.name)}" ` : ''}${s.id} (${s.problem})`).join('; ')}.`);
  if (sidecar.highlight.length > 0) lines.push(`Highlighted: ${sidecar.highlight.map((h) => `${h.kind} "${asciiSafe(h.name)}" ${h.id}${h.inView ? '' : ' (not in view)'}`).join('; ')}.`);
  if (sidecar.diff) {
    const d = sidecar.diff;
    lines.push(`Diff vs ${asciiSafe(d.description)}: ${d.counts.added} added (+n, green), ${d.counts.removed} removed (-n, red dashed), ${d.counts.changed} changed (~n, yellow)${d.style === 'outline' ? '; outlines only, nothing filled' : ''}${d.filteredKinds ? `; only the kinds ${d.filteredKinds.join(', ')}` : ''}.`);
    for (const g of d.groups ?? []) {
      lines.push(`  ${g.change === 'added' ? '+' : g.change === 'removed' ? '-' : '~'}x${g.count} ${g.change} ${g.kind}${g.fields ? ` fields: ${g.fields.join(',')}` : ''}: ${g.count} of the entries ${g.entries[0]}..${g.entries[1]} share ONE plate${g.world ? ` at (${fmt(g.world.x)}, ${fmt(g.world.y)})` : ''}${g.badgeDrawn ? '' : ' (not drawn: out of view or no room)'}`);
    }
    for (const f of d.mapFields) lines.push(`  map field ${f.field}: ${asciiSafe(JSON.stringify(f.before))} -> ${asciiSafe(JSON.stringify(f.after))}`);
    const loose = d.entries.filter((e) => e.group === undefined);
    for (const e of loose.slice(0, 30)) {
      const sym = e.change === 'added' ? '+' : e.change === 'removed' ? '-' : '~';
      const where = e.bbox ? ` x ${fmt(e.bbox.minX)}..${fmt(e.bbox.maxX)}, y ${fmt(e.bbox.minY)}..${fmt(e.bbox.maxY)}` : '';
      lines.push(`  ${sym}${e.n} ${e.change} ${e.kind} ${e.name !== '' ? `"${asciiSafe(e.name)}" ` : ''}${e.id}${e.fields ? ` fields: ${e.fields.join(',')}` : ''}${where}`);
    }
    if (loose.length > 30) lines.push(`  ... ${loose.length - 30} more changes in the sidecar`);
  }
  if (sidecar.issues.length > 0) {
    lines.push('Issues (numbered badges):');
    for (const i of sidecar.issues.slice(0, 20)) lines.push(`  ${i.n} [${i.level}] ${i.code} at (${Math.round(i.world.x)}, ${Math.round(i.world.y)})${i.drawn ? '' : ' (not drawn: out of view or no room)'}: ${asciiSafe(i.message)}`);
    if (sidecar.issues.length > 20) lines.push(`  ... ${sidecar.issues.length - 20} more in the sidecar`);
  }
  if (sidecar.warnings.length > 0) {
    lines.push('Warnings:');
    for (const wn of sidecar.warnings) lines.push(`  - [${wn.code} ${wn.level}] ${wn.message}${wn.hint ? ` (${wn.hint})` : ''}`);
  }
  if (sidecar.legend.length > 0) {
    lines.push('Legend:');
    const legendOn = sidecar.layers.find((l) => l.name === 'legend')?.drawn === true;
    for (const l of sidecar.legend) lines.push(`  ${l.swatch ?? '-'}  ${l.label}${l.onImage === false ? (legendOn ? ' (not on the image: too little room)' : ' (legend layer off: add --layers legend)') : ''}`);
    if (sidecar.legendMode === 'strip' || sidecar.legendMode === 'plate+strip') lines.push('  (the numbered chips along the top edge of the picture are the ground colours above, in painter order)');
  }
  if (sidecar.markers.length > 0) {
    lines.push(`Markers (n  type/kind  name  world  px  label) - ${sidecar.markers.length} in view, numbers are stable for this map state:`);
    for (const m of sidecar.markers.slice(0, maxMarkerLines)) {
      lines.push(`  ${m.n}  ${m.type}/${m.kind === '' ? '-' : asciiSafe(m.kind)}  "${asciiSafe(m.name)}"  (${Math.round(m.world.x)}, ${Math.round(m.world.y)})  (${m.px.x}, ${m.px.y})  ${m.label}`);
    }
    if (sidecar.markers.length > maxMarkerLines) lines.push(`  ... ${sidecar.markers.length - maxMarkerLines} more markers${sidecarPath ? ` in ${sidecarPath}` : ' in the sidecar'}`);
  }
  return lines;
}
