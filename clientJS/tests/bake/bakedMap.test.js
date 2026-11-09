import { describe, it, expect } from 'vitest';
import { BakedMap } from '../../src/bake/bakedMap.js';
import { TileLoader } from '../../src/bake/tileLoader.js';
import { DEFAULT_LODS, TILE_PX, grid } from '../../src/bake/manifest.js';

const MIB = 1024 * 1024;
const bounds = { x: 0, y: 0, w: 3000, h: 3000 };
const manifest = { map: 't', inputHash: 'h', bounds, tile: TILE_PX, outerColor: 0, bytes: 0, lods: DEFAULT_LODS.map((l) => grid(bounds, l.margin, l.pxPerUnit)) };
const tick = () => new Promise((r) => setTimeout(r, 0));

function setup({ hold = () => false, cacheBytes = 48 * MIB } = {}) {
    const released = [];
    const uploads = [];
    const loader = new TileLoader({
        load: (t) => (hold(t) ? new Promise(() => {}) : Promise.resolve({ lod: t.lod, col: t.col, row: t.row, close() {} })),
    });
    const uploader = {
        upload(image) { uploads.push(image); return { handle: { id: `${image.lod}/${image.col}/${image.row}` }, bytes: MIB }; },
        release(h) { released.push(h.id); },
    };
    const map = new BakedMap({ manifest, loader, uploader, cacheBytes });
    return { map, loader, uploads, released };
}

const view = (x, y, w, h) => ({ x, y, w, h });

describe('BakedMap', () => {
    it('uploads at most one tile per frame and ends up drawing every tile in view at the chosen LOD', async () => {
        const { map, uploads } = setup();
        const v = view(1000, 1000, 800, 600);
        let before = 0;
        for (let f = 0; f < 80; f++) {
            map.update(v, 1.0);
            expect(uploads.length - before).toBeLessThanOrEqual(1);
            before = uploads.length;
            await tick();
        }
        expect(map.lod).toBe(0);
        const drawn = map.update(v, 1.0);
        const n = map.drawnCount;
        expect(n).toBeGreaterThan(0);
        for (let i = 0; i < n; i++) expect(drawn[i].lod).toBe(0);
        // every drawn tile is a 512-unit square on the lattice and the view is covered
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (let i = 0; i < n; i++) {
            expect(drawn[i].size).toBe(512);
            minX = Math.min(minX, drawn[i].x); maxX = Math.max(maxX, drawn[i].x + 512);
            minY = Math.min(minY, drawn[i].y); maxY = Math.max(maxY, drawn[i].y + 512);
        }
        expect(minX).toBeLessThanOrEqual(1000);
        expect(maxX).toBeGreaterThanOrEqual(1800);
        expect(minY).toBeLessThanOrEqual(1000);
        expect(maxY).toBeGreaterThanOrEqual(1600);
        expect(map.idle).toBe(true);
    });

    it('draws the coarsest tile as a stand-in while fine tiles are still loading, coarse first', async () => {
        const { map } = setup({ hold: (t) => t.lod === 0 });
        const v = view(1000, 1000, 800, 600);
        for (let f = 0; f < 30; f++) { map.update(v, 1.0); await tick(); }
        const drawn = map.update(v, 1.0);
        expect(map.drawnCount).toBeGreaterThan(0);
        for (let i = 0; i < map.drawnCount; i++) expect(drawn[i].lod).toBe(2);
        expect(map.stats.resident).toBeGreaterThan(0);
    });

    it('orders stand-ins before the fine tiles that did arrive', async () => {
        // lod 0 tile (col 3, row 3 on this lattice) arrives, the rest of lod 0 does not
        const { map } = setup({ hold: (t) => t.lod === 0 && !(t.col === 3 && t.row === 3) });
        const v = view(1000, 1000, 800, 600);
        for (let f = 0; f < 40; f++) { map.update(v, 1.0); await tick(); }
        const drawn = map.update(v, 1.0);
        const lodsDrawn = Array.from({ length: map.drawnCount }, (_, i) => drawn[i].lod);
        expect(lodsDrawn).toContain(0);
        expect(lodsDrawn).toContain(2);
        expect(lodsDrawn).toEqual([...lodsDrawn].sort((a, b) => b - a)); // coarse first
    });

    it('coarsens when the tiles would not fit the memory budget, and stays under the cap', async () => {
        const { map, released } = setup({ cacheBytes: 12 * MIB });
        const wide = view(0, 0, 2400, 2400); // many LOD0 tiles
        for (let f = 0; f < 60; f++) { map.update(wide, 1.0); await tick(); }
        expect(map.lod).toBeGreaterThan(0);
        // pan far away: old tiles are evicted, resident bytes stay within the cap
        const far = view(2400, 2400, 400, 400);
        for (let f = 0; f < 60; f++) { map.update(far, 1.0); await tick(); }
        expect(map.cache.totalBytes).toBeLessThanOrEqual(12 * MIB);
        expect(released.length).toBeGreaterThan(0);
    });

    it('never evicts a tile that is in view', async () => {
        const { map } = setup({ cacheBytes: 16 * MIB });
        const v = view(500, 500, 1500, 1500);
        for (let f = 0; f < 80; f++) { map.update(v, 1.0); await tick(); }
        const drawn = map.update(v, 1.0);
        const keys = new Set();
        for (let i = 0; i < map.drawnCount; i++) keys.add(`${drawn[i].lod}/${drawn[i].col}/${drawn[i].row}`);
        expect(keys.size).toBe(map.drawnCount);
        for (let f = 0; f < 10; f++) map.update(v, 1.0);
        expect(map.drawnCount).toBeGreaterThan(0);
    });

    it('reset releases every tile', async () => {
        const { map, released } = setup();
        const v = view(1000, 1000, 800, 600);
        for (let f = 0; f < 30; f++) { map.update(v, 1.0); await tick(); }
        const n = map.cache.size;
        expect(n).toBeGreaterThan(0);
        map.reset();
        expect(released.length).toBe(n);
        expect(map.cache.size).toBe(0);
    });

    it('survives an upload that throws: counts it, closes the image, and does not fetch that tile again at once', async () => {
        let boom = true;
        const closed = [];
        const released = [];
        const loader = new TileLoader({
            load: (t) => Promise.resolve({ lod: t.lod, col: t.col, row: t.row, close() { closed.push(`${t.lod}/${t.col}/${t.row}`); } }),
            timeoutMs: 0,
        });
        const uploader = {
            upload(image) {
                if (boom) throw new Error('texImage2D failed');
                return { handle: { id: 'ok' }, bytes: MIB };
            },
            release(h) { released.push(h.id); },
        };
        const map = new BakedMap({ manifest, loader, uploader });
        const v = view(1000, 1000, 800, 600);
        for (let f = 0; f < 6; f++) { expect(() => map.update(v, 1.0)).not.toThrow(); await tick(); }
        expect(map.stats.uploadFailures).toBeGreaterThan(0);
        expect(map.stats.uploads).toBe(0);
        expect(map.stats.lastError).toMatch(/upload: texImage2D failed/);
        expect(closed.length).toBeGreaterThan(0);
        expect(loader.stats.failures).toBe(map.stats.uploadFailures);
        // once uploads work again the map recovers by itself
        boom = false;
        for (let f = 0; f < 30; f++) { map.update(v, 1.0); await tick(); }
        expect(map.stats.uploads).toBeGreaterThan(0);
        expect(map.drawnCount).toBeGreaterThan(0);
    });

});
