// The flat fallback (D2): a map without a usable bake is drawn from its `<id>.client.json` as flat colour zones on parchment paper, with
// no shadows, paper grain or marks. It reuses the whole bake pipeline: it fabricates a manifest with the same three LODs and paints each
// 512 px tile lazily with Canvas2D when the loader asks for it (only the tiles in view are ever painted), so LOD choice, the LRU, the
// upload budget and the vignette are shared with the real bake.
import { DEFAULT_LODS, TILE_PX, grid } from './manifest.js';
import { makeCanvas } from '../core/canvas.js';
import { rgbToCss } from '../core/color.js';
import { assetUrl, fetchJson } from '../net/assets.js';

export const PAPER_COLOR = 0xa9925e;
const DEFAULT_OBSTACLE = '#5a463a';
const FOREST_ALPHA = 0.9;

function pointsOf(poly) {
    return Array.isArray(poly) ? poly : poly && Array.isArray(poly.points) ? poly.points : [];
}

/** Bounding box of every polygon of the file, or null when it has none. */
export function mapBounds(data) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const key of ['ground', 'bakedObstacles', 'obstacles', 'forests', 'bushes']) {
        for (const z of data[key] || []) {
            for (const p of pointsOf(z)) {
                if (p.x < x0) x0 = p.x;
                if (p.x > x1) x1 = p.x;
                if (p.y < y0) y0 = p.y;
                if (p.y > y1) y1 = p.y;
            }
        }
    }
    return x0 <= x1 ? { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) } : null;
}

/** The painter's-order shape list: ground zones, then obstacles (the baked unions when present), forests, bushes. Each has a bbox for culling. */
export function collectShapes(data) {
    const shapes = [];
    const add = (poly, fill, alpha, stroke) => {
        const pts = pointsOf(poly);
        if (pts.length < 3) return;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const p of pts) {
            if (p.x < x0) x0 = p.x;
            if (p.x > x1) x1 = p.x;
            if (p.y < y0) y0 = p.y;
            if (p.y > y1) y1 = p.y;
        }
        const holes = Array.isArray(poly.holes) ? poly.holes.map(pointsOf).filter((h) => h.length >= 3) : [];
        shapes.push({ pts, holes, fill, alpha, stroke, x0, y0, x1, y1 });
    };
    for (const z of data.ground || []) add(z, z.color || '#7d8d58', 1, false);
    const solid = data.bakedObstacles && data.bakedObstacles.length ? data.bakedObstacles : data.obstacles || [];
    for (const o of solid) add(o, o.color || DEFAULT_OBSTACLE, 1, true);
    for (const f of data.forests || []) add(f, f.color || '#3e5a32', FOREST_ALPHA, false);
    for (const b of data.bushes || []) add(b, b.color || '#587a3c', 1, false);
    return shapes;
}

/** A manifest with the bake's LOD lattice around the map's extent (so the rest of the pipeline cannot tell it from a bake). */
export function buildFlatManifest(data) {
    const bounds = mapBounds(data);
    if (!bounds) return null;
    const lods = DEFAULT_LODS.map((l) => grid(bounds, l.margin, l.pxPerUnit, TILE_PX));
    return { map: String(data.mapId || ''), inputHash: 'flat', bounds, tile: TILE_PX, outerColor: PAPER_COLOR, lods, bytes: 0, flat: true };
}

/**
 * Paints tile (col, row) of `lod` into a 512x512 2D context. `ctx` is a CanvasRenderingContext2D / OffscreenCanvasRenderingContext2D.
 */
export function paintTile(ctx, shapes, lod, col, row, paperCss) {
    const ppu = lod.pxPerUnit;
    const wx0 = lod.x + col * lod.tileWorld;
    const wy0 = lod.y + row * lod.tileWorld;
    const wx1 = wx0 + lod.tileWorld;
    const wy1 = wy0 + lod.tileWorld;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = paperCss;
    ctx.fillRect(0, 0, TILE_PX, TILE_PX);
    ctx.setTransform(ppu, 0, 0, ppu, -wx0 * ppu, -wy0 * ppu);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 1.5 / ppu;
    for (const s of shapes) {
        if (s.x1 < wx0 || s.x0 > wx1 || s.y1 < wy0 || s.y0 > wy1) continue;
        ctx.beginPath();
        ctx.moveTo(s.pts[0].x, s.pts[0].y);
        for (let i = 1; i < s.pts.length; i++) ctx.lineTo(s.pts[i].x, s.pts[i].y);
        ctx.closePath();
        for (const h of s.holes) {
            ctx.moveTo(h[0].x, h[0].y);
            for (let i = 1; i < h.length; i++) ctx.lineTo(h[i].x, h[i].y);
            ctx.closePath();
        }
        ctx.globalAlpha = s.alpha;
        ctx.fillStyle = s.fill;
        ctx.fill('evenodd');
        if (s.stroke) {
            ctx.globalAlpha = 1;
            ctx.strokeStyle = 'rgba(30,20,10,0.55)';
            ctx.stroke();
        }
    }
    ctx.globalAlpha = 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/**
 * A copy of the painted tile that stays valid while the scratch canvas is painted again: an ImageBitmap where the WebView can make one,
 * else a canvas copy (a valid texture source too).
 */
export async function snapshotCanvas(canvas, bitmapFn = typeof createImageBitmap === 'function' ? createImageBitmap : null, newCanvas = makeCanvas) {
    if (bitmapFn) {
        try { return await bitmapFn(canvas); } catch { /* fall through to the canvas copy */ }
    }
    const copy = newCanvas(canvas.width, canvas.height);
    copy.getContext('2d').drawImage(canvas, 0, 0);
    return copy;
}

/**
 * Builds the fallback for a parsed client.json: {manifest, load}. `load(task)` paints one tile and returns an ImageBitmap; paints are
 * serialised and yield to the event loop between tiles so a burst of them never freezes a frame for long.
 * @returns {{manifest: object, load: (task: {lod: number, col: number, row: number}) => Promise<ImageBitmap>}|null}
 */
export function createFlatMap(data) {
    const manifest = buildFlatManifest(data);
    if (!manifest) return null;
    const shapes = collectShapes(data);
    const paper = rgbToCss(PAPER_COLOR);
    let canvas = null;
    let ctx = null;
    let chain = Promise.resolve();
    const load = (task) => {
        const job = chain.then(async () => {
            await new Promise((r) => setTimeout(r, 0));
            if (!canvas) {
                canvas = makeCanvas(TILE_PX, TILE_PX);
                ctx = canvas.getContext('2d', { alpha: false });
            }
            paintTile(ctx, shapes, manifest.lods[task.lod], task.col, task.row, paper);
            return snapshotCanvas(canvas);
        });
        chain = job.catch(() => {});
        return job;
    };
    return { manifest, load };
}

/** Fetches `<id>.client.json` and builds the fallback; null when it is missing or has no geometry. */
export async function loadFlatMap(origin, mapId, fetchFn = globalThis.fetch) {
    try {
        return createFlatMap(await fetchJson(assetUrl(origin, `/maps/${mapId}/${mapId}.client.json`), fetchFn));
    } catch {
        return null;
    }
}
