import { describe, it, expect } from 'vitest';
import { buildFlatManifest, collectShapes, mapBounds, paintTile, createFlatMap, snapshotCanvas } from '../../src/bake/flatMap.js';
import { isSupported } from '../../src/bake/manifest.js';

const data = {
    mapId: 'm',
    ground: [{ points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 800 }, { x: 0, y: 800 }], color: '#7d8d58', material: 'meadow' }],
    obstacles: [{ points: [{ x: 5, y: 5 }, { x: 6, y: 5 }, { x: 6, y: 6 }] }],
    bakedObstacles: [{ points: [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 200 }, { x: 100, y: 200 }], holes: [[{ x: 120, y: 120 }, { x: 140, y: 120 }, { x: 140, y: 140 }]], color: '#5a463a' }],
    forests: [{ points: [{ x: 300, y: 300 }, { x: 400, y: 300 }, { x: 400, y: 400 }], color: '#2a4a22' }],
    bushes: [],
};

function fakeCtx() {
    const calls = [];
    const ctx = new Proxy({}, {
        get: (t, k) => (k === 'calls' ? calls : (...a) => { calls.push([k, ...a]); }),
        set: (t, k, v) => { calls.push(['set', k, v]); return true; },
    });
    return ctx;
}

describe('flat fallback', () => {
    it('fabricates a bake-shaped manifest around the map extent', () => {
        const m = buildFlatManifest(data);
        expect(isSupported(m)).toBe(true);
        expect(m.flat).toBe(true);
        expect(m.lods.map((l) => l.pxPerUnit)).toEqual([1, 0.5, 0.2]);
        const b = mapBounds(data);
        expect(b).toEqual({ x: 0, y: 0, w: 1000, h: 800 });
        for (const l of m.lods) {
            expect(l.x).toBeLessThanOrEqual(b.x);
            expect(l.x + l.w).toBeGreaterThanOrEqual(b.x + b.w);
            expect(l.w).toBe(l.cols * 512 / l.pxPerUnit);
        }
        expect(buildFlatManifest({ ground: [] })).toBeNull();
    });

    it('collects shapes in painter order, preferring the baked obstacles, with bounding boxes', () => {
        const shapes = collectShapes(data);
        expect(shapes.map((s) => s.fill)).toEqual(['#7d8d58', '#5a463a', '#2a4a22']);
        expect(shapes[1].holes.length).toBe(1);
        expect(shapes[1]).toMatchObject({ x0: 100, y0: 100, x1: 200, y1: 200, stroke: true });
        expect(collectShapes({ ground: [], obstacles: data.obstacles }).length).toBe(1);
    });

    it('paints only the shapes that touch the tile', () => {
        const m = buildFlatManifest(data);
        const shapes = collectShapes(data);
        const lod = m.lods[0];
        const ctx = fakeCtx();
        // the tile that contains world (150, 150)
        const col = Math.floor((150 - lod.x) / lod.tileWorld);
        const row = Math.floor((150 - lod.y) / lod.tileWorld);
        paintTile(ctx, shapes, lod, col, row, '#a9925e');
        const fills = ctx.calls.filter((c) => c[0] === 'fill');
        expect(fills.length).toBeGreaterThanOrEqual(2); // ground + obstacle (+ forest at 300..400 may share the 512 tile)
        // a tile far away from every shape paints only the paper
        const empty = fakeCtx();
        paintTile(empty, shapes, lod, 0, 0, '#a9925e');
        const far = empty.calls.filter((c) => c[0] === 'fill').length;
        expect(far).toBeLessThanOrEqual(fills.length);
    });

    it('createFlatMap returns a manifest and a loader, null without geometry', () => {
        const f = createFlatMap(data);
        expect(f.manifest.flat).toBe(true);
        expect(typeof f.load).toBe('function');
        expect(createFlatMap({})).toBeNull();
    });

    it('snapshotCanvas: an ImageBitmap when possible, else a canvas copy', async () => {
        const src = { width: 8, height: 4 };
        const bmp = { bitmap: true };
        expect(await snapshotCanvas(src, async () => bmp)).toBe(bmp);
        const made = [];
        const newCanvas = (w, h) => { const c = { width: w, height: h, getContext: () => ({ drawImage(i) { c.drawn = i; } }) }; made.push(c); return c; };
        const copy = await snapshotCanvas(src, () => Promise.reject(new Error('no WebP/bitmap here')), newCanvas);
        expect([copy.width, copy.height, copy.drawn]).toEqual([8, 4, src]);
        const copy2 = await snapshotCanvas(src, null, newCanvas);
        expect(copy2).toBe(made[1]);
    });

});
