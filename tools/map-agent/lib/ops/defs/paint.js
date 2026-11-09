// Paint ops (round 2): ground colour as DATA, in painter order, made of colour zones.
//
//   paint.rings    a smooth gradient: concentric bands around / inside a shape (fill) or shading along its edge (rim)
//   paint.patches  a patchwork biome: a mosaic of close tones with organic borders, plus optional lighter / darker blobs on top
//
// The game client draws flat vector fills (no blending), so a gradient IS a stack of bands: the ops pick enough bands, spaced evenly in OKLab,
// for the colour steps to read as one gradient. Geometry lives in lib/geom/{rings,halfplane}.js, the layout in lib/ops/placement/{gradient,patches}.js.

import { totalArea } from '../../geom/poly.js';
import { chunkByVertices } from '../../geom/clip.js';
import { SLIVER_WIDTH } from '../../kernel/limits.js';
import { OPS_CODES } from '../codes.js';
import { CAMP_CODES as C } from '../codes.camps.js';
import { GRADIENT_PROPS, checkGradient, buildGradient, emitGradient, gradientDetails, clipToTerritory } from '../placement/gradient.js';
import { buildPatches, buildAccents } from '../placement/patches.js';
import { preparePalette } from '../placement/template.js';
import { buildAvoidSet, avoidParam } from '../placement/avoid.js';
import { excludeParam, subtractExcluded } from '../placement/exclude.js';
import * as P from '../params.js';

/** A shard under this many square units after cutting is not ground. */
const MIN_PIECE = 150;
const CLIP_NOTICE = 0.005;

/** The area of a paint op, cut at the territory edge (or at the edge moved `inset` units inwards) when `clip` or `inset` say so (OPS-171 tells how much was cut; an explicit `inset` clips on purpose and stays silent). */
function paintArea(ctx, spec, clip, rel, inset = 0) {
  const region = ctx.shape(spec, rel);
  if (!clip && !(inset > 0)) return region;
  const cut = clipToTerritory(ctx, region, { inset });
  if (cut.region.length === 0) ctx.fail(OPS_CODES.E_EMPTY_GEOMETRY, `${rel}: the shape lies completely outside the territory${inset > 0 ? ` (inside ${inset} of its edge)` : ''}, so there is nothing to paint`, { hint: 'move the area inside the territory, or set "clip": false to paint outside it anyway' });
  if (cut.share > CLIP_NOTICE && !(inset > 0)) ctx.warn(C.I_PAINT_CLIPPED, `${rel}: ${Math.round(cut.share * 100)}% of the area lay outside the territory and was clipped away`, { level: 'info', rank: cut.share });
  return cut.region;
}

export const paintOps = [
  {
    name: 'paint.rings',
    kind: 'create',
    summary: 'Ground colour as a smooth gradient of concentric bands: around the middle of a shape (fill) or shading along its edge (rim).',
    description:
      'The game draws flat colour polygons, so a gradient is a stack of bands; the tool picks the number of bands (4 to 12) so that neighbouring colours differ by at most maxDeltaE (OKLab) and ramps the palette anchors evenly. ' +
      'mode "fill": ring k is the area shrunk by k x band width, painted outermost first, so palette[0] sits at the outline and the last colour at the centre (a halo of a camp, scorched earth, a pool of light). ' +
      'mode "rim": band k lies between the outline and the area shrunk by (bands - k) x band width, so palette[0] is the wide, inner side and the last colour hugs the edge (edge shading of the territory, a cliff foot). ' +
      'Give depth (the whole gradient) or step (one band); "ragged" makes the contour lines organic. The area is clipped to the territory by default. Roles: rim, halo (fill). details.colorZonesCreated counts the bands.',
    roles: ['rim', 'halo'],
    params: {
      area: P.shapeSpec('The area to shade (ShapeSpec), e.g. {"type":"territory"} for the map edge or an offset of a camp outline.', { required: true }),
      mode: { type: 'string', enum: ['fill', 'rim'], default: 'fill', description: '"fill": rings shrinking from the outline to the centre. "rim": bands growing from the edge inwards (the last band is the narrow one at the edge).' },
      ...GRADIENT_PROPS,
      ...P.groundEdge,
      ...P.groundRelief,
      clip: { type: 'boolean', default: true, description: 'Cut the area at the territory edge first (ground painted outside is never seen). false keeps it.' },
      name: P.name('Name of the colour zones; {n} is the band number from 1 (painter order), e.g. "Rim shade {n}".'),
      extra: P.extra,
      order: P.order,
    },
    check(p, path, errors) {
      checkGradient(p, path, errors);
    },
    example: { op: 'paint.rings', as: 'scorch', area: { type: 'ellipse', cx: -300, cy: 200, rx: 300, ry: 260 }, palette: ['#4a3f35', '#2d2723'], depth: 150 },
    run(ctx, p) {
      const base = paintArea(ctx, p.area, p.clip, 'area');
      const built = buildGradient(ctx, base, p, { mode: p.mode, rel: 'palette', noiseKey: 'rings' });
      const { zones, bands } = emitGradient(ctx, built, { name: p.name, role: p.mode === 'rim' ? 'rim' : 'halo', rel: 'area', extra: p.extra, feather: p.feather, edge: p.edge, height: p.height, zoneOrder: p.zoneOrder });
      const colors = built.bands.map((b) => b.color);
      const span = colors.length > 0 ? `${colors[0]}..${colors[colors.length - 1]}` : 'none';
      return {
        summary: `${p.mode}: ${built.bands.length} band(s) ${Math.round(built.step)} wide, colours ${span}, max step dE ${built.plan.maxStep.toFixed(1)}, ${zones} colour zone(s)`,
        details: { ...gradientDetails(ctx, built, zones), list: bands },
      };
    },
  },

  {
    name: 'paint.patches',
    kind: 'create',
    summary: 'Ground colour as a patchwork biome: a mosaic of close tones with organic borders, plus optional lighter / darker blobs scattered on top.',
    description:
      'The area is cut into irregular cells (sites at least 0.8 x cell apart, own half-plane Voronoi), the cell borders are wobbled by a smooth domain warp (no gaps or overlaps between neighbours), every cell takes a tone of the palette from a smooth noise field ' +
      '(neighbouring cells get neighbouring tones; every tone is used about equally often; mix.jitter adds randomness) and the cells of one tone are united into few colour zones. ' +
      'Put tones in the order you want them to flow (dark to light, say). accents scatters blobs on top, each a lighter / darker version (shift = OKLab lightness) of the tone under it, as the child feature "<as>~accents". ' +
      'The area is clipped to the territory by default; the patches of one op never overlap each other, use order to place the biome above the ground wash. Roles: patch.',
    roles: ['patch'],
    params: {
      area: P.shapeSpec('Where the biome lies (ShapeSpec); give it an organic edge with {"type":"ragged","of":...}.', { required: true }),
      palette: { type: 'array', items: P.color(), minItems: 2, maxItems: 8, description: 'The tones of the mosaic (two to eight hex colours, 3 or 4 close tones read best), in the order they should flow into each other. Required.', required: true },
      cell: { type: 'array', items: { type: 'number', min: 60, max: 3000 }, minItems: 2, maxItems: 2, default: [220, 380], description: 'Cell size range [min, max] in world units: the spacing of the patches (the mean of the two is used). Enlarged automatically above 400 cells.' },
      mix: {
        type: 'object',
        properties: {
          scale: { type: 'number', min: 60, max: 20000, description: 'Wavelength of the tone field in world units (default 2.2 cells): how large the regions of one tone are.' },
          jitter: { type: 'number', min: 0, max: 1, description: 'Randomness mixed into the tone field: 0 = smooth drifts of tone, 1 = salt and pepper (default 0.25).' },
          seed: { type: 'integer', description: 'Pins the tone field absolutely.' },
        },
        description: 'How the tones are spread over the cells.',
      },
      warp: {
        type: 'object',
        properties: {
          amp: { type: 'number', min: 0, max: 1000, description: 'How far borders wander in world units (default 0.27 cells).' },
          scale: { type: 'number', min: 20, max: 5000, description: 'Wavelength of the wandering in world units (default 0.7 cells).' },
          seed: { type: 'integer', description: 'Pins the border wobble absolutely.' },
        },
        description: 'The wobble of the borders between patches.',
      },
      merge: { type: 'boolean', default: true, description: 'Unite the cells of one tone into few colour zones (default). false keeps one zone per cell.' },
      minArea: { type: 'number', min: 0, max: 100000, default: 300, description: 'Pieces smaller than this (square units) are dropped as dust.' },
      minWidth: { type: 'number', min: 0, max: 200, default: SLIVER_WIDTH, description: `Pieces thinner than this everywhere (a hairline strip left between two almost coincident outlines) are dropped as slivers, as the validator's cz.sliver would report them; 0 keeps every piece. details.dropped counts what went.` },
      exclude: excludeParam('the biome area'),
      ...P.groundEdge,
      ...P.groundRelief,
      accents: {
        type: 'object',
        properties: {
          count: { type: 'integer', min: 0, max: 300, required: true, description: 'How many blobs to scatter (fewer when they do not fit).' },
          size: { type: 'array', items: { type: 'number', min: 8, max: 600 }, minItems: 2, maxItems: 2, default: [40, 90], description: 'Blob radius range [min, max].' },
          shift: { type: 'number', min: 0.01, max: 0.3, default: 0.05, description: 'How much lighter / darker than the tone under it (OKLab lightness; 0.05 is a visible but gentle accent).' },
          tone: { type: 'string', enum: ['both', 'darker', 'lighter'], default: 'both', description: 'Only darker blobs, only lighter ones, or a mix.' },
          roughness: { type: 'number', min: 0, max: 0.7, default: 0.35, description: 'Blob outline roughness.' },
          avoid: avoidParam('Keep the blobs clear of things that exist ABOVE this op in the batch: "zones" (camps), "roads", "points", "@ref" or { ref | select | shape | class, margin } (default margin 40). A blob painted under a camp or a road that is drawn later would be wasted.'),
          name: P.name('Name of the blobs; {n} counts from 1.'),
          ...P.groundEdge,
          ...P.groundRelief,
        },
        description: 'Optional blobs on top of the mosaic.',
      },
      inset: { type: 'number', min: 0, max: 2000, default: 0, description: 'Keep the biome (patches and accents) this far inside the territory edge, e.g. the depth of a rim that is shaded later (a rim paints over everything below it, so a biome patch hidden completely under it is wasted).' },
      clip: { type: 'boolean', default: true, description: 'Cut the area at the territory edge first (ground painted outside is never seen).' },
      name: P.name('Name of the patch zones; {n} counts from 1, e.g. "Forest floor {n}".'),
      extra: P.extra,
      order: P.order,
    },
    check(p, path, errors) {
      if (p.cell[0] > p.cell[1]) errors.push({ path: `${path}.cell`, message: 'expected [min, max] with min <= max' });
      if (p.accents && p.accents.size && p.accents.size[0] > p.accents.size[1]) errors.push({ path: `${path}.accents.size`, message: 'expected [min, max] with min <= max' });
    },
    example: { op: 'paint.patches', as: 'forest', area: { type: 'ellipse', cx: 500, cy: -400, rx: 600, ry: 400 }, palette: ['#2f3a22', '#2c3820', '#33402a'], accents: { count: 12 } },
    run(ctx, p) {
      const palette = p.palette;
      const { region: area, cut } = subtractExcluded(ctx, paintArea(ctx, p.area, p.clip, 'area', p.inset), p.exclude, 'exclude');
      const built = buildPatches({
        area,
        tones: palette.length,
        cell: p.cell,
        rng: ctx.rngFor('patches:sites'),
        warp: { seed: ctx.pinnedSeed(p.warp?.seed), amp: p.warp?.amp, scale: p.warp?.scale },
        mix: { seed: ctx.pinnedSeed(p.mix?.seed), scale: p.mix?.scale, jitter: p.mix?.jitter },
        merge: p.merge,
        minArea: p.minArea,
        minWidth: p.minWidth,
      });
      if (built.enlarged) ctx.warn(C.I_PATCH_CELLS, `the area needs more than 400 cells at the asked size: cells are about ${Math.round(built.cell)} wide instead`, { level: 'info' });

      let zones = 0;
      const usedTones = new Set();
      for (const { tone, region } of built.regions) {
        const { pieces } = chunkByVertices(region);
        const kept = pieces.filter((ex) => totalArea([ex]) >= MIN_PIECE);
        if (kept.length === 0) continue;
        for (const piece of kept) {
          const made = ctx.emit.polygons([piece], { as: 'colorZone', name: p.name ? P.applyName(p.name, zones + 1) : undefined, color: palette[tone], feather: p.feather, edge: p.edge, height: p.height, zoneOrder: p.zoneOrder, extra: { ...p.extra, role: 'patch' }, rel: 'area' });
          zones += made.length;
        }
        usedTones.add(tone);
      }

      let accents = 0;
      if (p.accents && p.accents.count > 0 && built.sites.length > 0) {
        const a = p.accents;
        const avoidSet = a.avoid && a.avoid.length > 0 ? buildAvoidSet(ctx, { avoid: a.avoid, cell: 10, defaultMargin: 40, reach: (a.size?.[1] ?? 90) * 1.5, rel: 'accents.avoid' }) : null;
        const list = buildAccents({
          avoidSet,
          area,
          sites: built.sites,
          siteColors: built.tone.map((t) => palette[t]),
          count: a.count,
          size: a.size ?? [40, 90],
          shift: a.shift ?? 0.05,
          tone: a.tone ?? 'both',
          roughness: a.roughness ?? 0.35,
          rngFor: (label) => ctx.rngFor(`patches:${label}`),
        });
        ctx.part('accents', () => {
          for (const blob of list) {
            const { pieces } = chunkByVertices(blob.region);
            for (const piece of pieces.filter((ex) => totalArea([ex]) >= 60)) {
              const made = ctx.emit.polygons([piece], { as: 'colorZone', name: a.name ? P.applyName(a.name, accents + 1) : undefined, color: blob.color, feather: a.feather, edge: a.edge, height: a.height, zoneOrder: a.zoneOrder, extra: { ...p.extra, role: 'patch' }, rel: 'accents' });
              accents += made.length;
            }
          }
        });
      }

      const all = ctx.visibleModel().colorZones.length;
      return {
        summary: `${built.sites.length} cells -> ${zones} colour zone(s) in ${usedTones.size} tone(s)${accents > 0 ? `, ${accents} accent blob(s)` : ''}${built.dropped.slivers > 0 ? `, ${built.dropped.slivers} sliver piece(s) dropped` : ''}${cut ? `, exclude cut ${cut.removed} square units` : ''}`,
        details: {
          cells: built.sites.length,
          cellSize: Math.round(built.cell),
          enlarged: built.enlarged,
          tones: palette.length,
          tonesUsed: usedTones.size,
          colorZonesCreated: zones + accents,
          patches: zones,
          accents,
          colorZonesOnMap: all,
          clipped: p.clip,
          dropped: built.dropped,
          ...(cut ? { exclude: cut } : {}),
        },
      };
    },
  },
];
