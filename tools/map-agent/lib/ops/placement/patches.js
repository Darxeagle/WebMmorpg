// The patchwork behind `paint.patches`: an irregular mosaic of close ground tones with organic borders, plus optional darker / lighter blobs
// scattered on top. Pure layout code (no ops, no emitting): the op in defs/paint.js resolves the area, calls these functions and emits the result.
//
//   layoutSites(area, mean, rng)          Poisson-like sites (dart throwing) inside the area, at least 0.8 x mean apart
//   buildPatches(opts)                    sites -> Voronoi cells (own half-plane clipping) -> domain-warped borders -> one tone per cell from a smooth
//                                         noise field -> cells of one tone united -> clipped to the area
//   buildAccents(opts)                    scattered blobs, each a darker or lighter version of the tone under it
//
// Borders: every cell edge is densified in a canonical direction and moved by a vector domain warp, a continuous function of position, so two
// neighbours that share an edge still share it (no gaps, no overlaps). The edge points are NOT thinned afterwards: a thinning that differed between
// the two sides of a border would open a hairline of the wash colour between two tones.

import { voronoiCells, warpedCell } from '../../geom/halfplane.js';
import { booleanRegions, isSliver } from '../../geom/clip.js';
import { boundsOfRegions, totalArea, exPolygonArea, blobPolygon, toRegion } from '../../geom/poly.js';
import { pointInEx } from '../../geom/region.js';
import { makeNoise, hash01 } from '../../geom/noise.js';
import { SpatialHash } from '../../geom/spatialhash.js';
import { shiftLightness } from '../../kernel/color.js';
import { seedFromString } from '../../kernel/rng.js';

/** More cells than this make the Voronoi step slow and the zone count huge: the cell size is enlarged instead. */
export const MAX_SITES = 400;
/** Dart throwing at distance 0.8 x mean packs about 1.09 sites per mean^2 of area. */
const SITES_PER_MEAN_SQ = 1.09;

const clamp01 = (v) => Math.max(0, Math.min(0.999999, v));

/**
 * The cell size that keeps the site count under the cap (or `mean` itself when it is large enough).
 * @param {number} areaSize
 * @param {number} mean
 */
export function effectiveCell(areaSize, mean) {
  const needed = Math.sqrt((SITES_PER_MEAN_SQ * areaSize) / (0.9 * MAX_SITES));
  return Math.max(mean, needed);
}

/**
 * Sites by dart throwing: uniform random points inside `area`, kept when at least `0.8 x mean` away from every site so far. Deterministic for a given rng.
 * @param {import('../../geom/poly.js').ExPolygon[]} area
 * @param {number} mean the mean cell size
 * @param {{ range: (a: number, b: number) => number }} rng
 * @returns {{ x: number, y: number }[]}
 */
export function layoutSites(area, mean, rng) {
  const b = boundsOfRegions(area);
  const minD = mean * 0.8;
  const hash = new SpatialHash(minD);
  const sites = [];
  const expected = (SITES_PER_MEAN_SQ * totalArea(area)) / (mean * mean);
  const attempts = Math.min(60000, Math.max(2000, Math.ceil(40 * expected)));
  for (let a = 0; a < attempts && sites.length < MAX_SITES; a++) {
    const s = { x: rng.range(b.minX, b.maxX), y: rng.range(b.minY, b.maxY) };
    if (pointInEx(area, s) < 0) continue;
    if (hash.someAround(s.x, s.y, 1, (o) => (o.x - s.x) ** 2 + (o.y - s.y) ** 2 < minD * minD)) continue;
    sites.push(s);
    hash.addPoint(s, s.x, s.y);
  }
  return sites;
}

/** Rank-normalises values to [0, 1): the smallest becomes ~0, the largest ~1, ties in index order. */
function rankNormalise(values) {
  const order = values.map((v, i) => ({ v, i })).sort((p, q) => p.v - q.v || p.i - q.i);
  const out = new Array(values.length);
  order.forEach((e, rank) => {
    out[e.i] = (rank + 0.5) / values.length;
  });
  return out;
}

/**
 * The tone index (0..tones-1) of every site: a smooth noise field read at the site, so neighbouring cells get neighbouring tones (not a
 * salt-and-pepper mosaic), ranked so that every tone is used about equally often; `jitter` (0..1) mixes in per-site randomness.
 * @param {{ x: number, y: number }[]} sites
 * @param {number} tones
 * @param {{ seed: number|string, scale: number, jitter: number }} field
 * @returns {number[]}
 */
export function toneIndices(sites, tones, { seed, scale, jitter }) {
  const noise = makeNoise(seed);
  const hseed = typeof seed === 'string' ? seedFromString(seed) : seed >>> 0;
  const z = rankNormalise(sites.map((s) => noise.fbm2(2, s.x / scale, s.y / scale)));
  const mixed = sites.map((s, i) => (1 - jitter) * z[i] + jitter * hash01(hseed, Math.round(s.x), Math.round(s.y)));
  return rankNormalise(mixed).map((u) => Math.floor(clamp01(u) * tones));
}

/**
 * The patchwork of one biome.
 * @param {object} o
 * @param {import('../../geom/poly.js').ExPolygon[]} o.area where the biome lies (already clipped by the caller)
 * @param {number} o.tones how many tones the palette has
 * @param {[number, number]} o.cell cell size range (the mean of the two is the cell size)
 * @param {{ range: (a: number, b: number) => number }} o.rng stream for the sites
 * @param {{ seed: number|string, amp?: number, scale?: number }} o.warp domain warp of the borders (amp / scale default to fractions of the cell)
 * @param {{ seed: number|string, scale?: number, jitter?: number }} o.mix the tone field
 * @param {boolean} [o.merge] unite the cells of one tone (default true); false keeps one region per cell
 * @param {number} [o.minArea] pieces under this many square units are dropped (dust)
 * @param {number} [o.minWidth] pieces thinner than this everywhere (a long strip between two almost coincident outlines) are dropped (slivers); 0 keeps them
 * @returns {{ sites: { x: number, y: number }[], tone: number[], cell: number, enlarged: boolean, regions: { tone: number, region: import('../../geom/poly.js').ExPolygon[], cells: number }[], dropped: { dust: number, slivers: number } }}
 */
export function buildPatches({ area, tones, cell: [cMin, cMax], rng, warp: w, mix: m, merge = true, minArea = 300, minWidth = 0 }) {
  const dropped = { dust: 0, slivers: 0 };
  /** The pieces of `region` that are ground: big enough and not a hairline; what is not is counted in `dropped`. */
  const solid = (region) =>
    region.filter((ex) => {
      if (exPolygonArea(ex) < minArea) {
        dropped.dust++;
        return false;
      }
      if (isSliver([ex], minWidth)) {
        dropped.slivers++;
        return false;
      }
      return true;
    });
  const wanted = (cMin + cMax) / 2;
  const mean = effectiveCell(totalArea(area), wanted);
  const sites = layoutSites(area, mean, rng);
  if (sites.length === 0) return { sites, tone: [], cell: mean, enlarged: mean > wanted, regions: [], dropped };
  const b = boundsOfRegions(area);
  const box = { minX: b.minX - 2 * mean, minY: b.minY - 2 * mean, maxX: b.maxX + 2 * mean, maxY: b.maxY + 2 * mean };
  const cells = voronoiCells(sites, box);

  const amp = w.amp ?? mean * 0.27;
  const scale = w.scale ?? mean * 0.7;
  const wn = makeNoise(`warp:${w.seed}`);
  const warp = (q) => ({ x: q.x + amp * wn.fbm2(2, q.x / scale + 11.7, q.y / scale), y: q.y + amp * wn.fbm2(2, q.x / scale, q.y / scale + 37.1) });
  const spacing = Math.max(20, mean / 10);
  const tone = toneIndices(sites, tones, { seed: `mix:${m.seed}`, scale: m.scale ?? mean * 2.2, jitter: m.jitter ?? 0.25 });

  /** @type {Map<number, import('../../geom/poly.js').ExPolygon[]>} */
  const byTone = new Map();
  const shaped = [];
  cells.forEach((c, i) => {
    if (c.length < 3) return;
    const ring = warpedCell(c, warp, spacing);
    if (merge) {
      if (!byTone.has(tone[i])) byTone.set(tone[i], []);
      byTone.get(tone[i]).push(toRegion(ring));
    } else shaped.push({ tone: tone[i], region: toRegion(ring) });
  });

  const regions = [];
  if (merge) {
    for (const t of [...byTone.keys()].sort((p, q) => p - q)) {
      const united = booleanRegions('union', byTone.get(t));
      const inside = solid(booleanRegions('intersect', united, area));
      if (inside.length > 0) regions.push({ tone: t, region: inside, cells: byTone.get(t).length });
    }
  } else {
    for (const s of shaped) {
      const inside = solid(booleanRegions('intersect', booleanRegions('union', [s.region]), area));
      if (inside.length > 0) regions.push({ tone: s.tone, region: inside, cells: 1 });
    }
  }
  return { sites, tone, cell: mean, enlarged: mean > wanted, regions, dropped };
}

/**
 * Scattered blobs inside the biome, each a lighter or darker version of the tone of the cell it lies in. Every blob draws from its own stream
 * (`rngFor(i)`), so adding a blob changes none of the others.
 * @param {object} o
 * @param {import('../../geom/poly.js').ExPolygon[]} o.area
 * @param {{ x: number, y: number }[]} o.sites the patch sites
 * @param {string[]} o.siteColors the colour of each site's cell
 * @param {number} o.count how many blobs to try to place
 * @param {[number, number]} o.size radius range
 * @param {number} o.shift OKLab lightness shift
 * @param {'both'|'darker'|'lighter'} o.tone
 * @param {number} o.roughness blob roughness 0..0.7
 * @param {{ test: (x: number, y: number, r: number) => unknown }|null} [o.avoidSet] an avoid set (placement/avoid.js): a blob whose bounding disc breaks a margin is not placed
 * @param {(label: string) => { next: () => number, range: (a: number, b: number) => number, int: (a: number, b: number) => number }} o.rngFor
 * @returns {{ color: string, dL: number, region: import('../../geom/poly.js').ExPolygon[] }[]}
 */
export function buildAccents({ area, sites, siteColors, count, size: [rMin, rMax], shift, tone, roughness, rngFor, avoidSet = null }) {
  const b = boundsOfRegions(area);
  const out = [];
  const placed = [];
  const spacing = (rMin + rMax) * 0.45;
  for (let i = 0; i < count; i++) {
    const rng = rngFor(`accent:${i}`);
    const r = rng.range(rMin, rMax);
    let spot = null;
    for (let t = 0; t < 30 && !spot; t++) {
      const p = { x: rng.range(b.minX, b.maxX), y: rng.range(b.minY, b.maxY) };
      if (pointInEx(area, p) < 0) continue;
      if (placed.some((o) => (o.x - p.x) ** 2 + (o.y - p.y) ** 2 < spacing * spacing)) continue;
      if (avoidSet && avoidSet.test(p.x, p.y, r * 1.4)) continue; // the blob lies inside a disc of 1.4 r (roughness)
      spot = p;
    }
    if (!spot) continue;
    placed.push(spot);
    let nearest = 0;
    let best = Infinity;
    sites.forEach((s, k) => {
      const d = (s.x - spot.x) ** 2 + (s.y - spot.y) ** 2;
      if (d < best) {
        best = d;
        nearest = k;
      }
    });
    const sign = tone === 'darker' ? -1 : tone === 'lighter' ? 1 : rng.next() < 0.5 ? -1 : 1;
    const blob = blobPolygon({ cx: spot.x, cy: spot.y, rx: r, ry: r * rng.range(0.6, 0.95), rotDeg: rng.range(0, 180), n: 22, roughness, octaves: 3, rng });
    const region = booleanRegions('intersect', booleanRegions('union', [toRegion(blob)]), area);
    if (region.length === 0) continue;
    out.push({ color: shiftLightness(siteColors[nearest], sign * shift), dL: sign * shift, region });
  }
  return out;
}
