import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { chooseLod, tilesInView, countTilesInView, tileAt, tilesThatFit } from '../../src/bake/lod.js';
import { parseManifest, grid, tileUrl, tileName, isSupported } from '../../src/bake/manifest.js';

const real = JSON.parse(readFileSync(new URL('../../../shared/maps/walled_town/walled_town.bake/walled_town.bake.json', import.meta.url), 'utf8'));
const manifest = parseManifest(real);
const lods = manifest.lods;

describe('manifest', () => {
    it('parses the committed walled_town bake', () => {
        expect(isSupported(manifest)).toBe(true);
        expect(lods.map((l) => l.pxPerUnit)).toEqual([1, 0.5, 0.2]);
        expect(lods[0]).toMatchObject({ cols: 14, rows: 13, tileWorld: 512 });
        expect(manifest.outerColor).toBe(0xa99260);
        expect(manifest.bounds).toEqual({ x: -2450, y: -3099, w: 5677, h: 5399 });
    });
    it('rejects broken manifests', () => {
        expect(parseManifest(null)).toBeNull();
        expect(parseManifest({ ...real, version: 2 })).toBeNull();
        expect(parseManifest({ ...real, lods: [] })).toBeNull();
        expect(parseManifest({ ...real, input_hash: '' })).toBeNull();
        const bad = JSON.parse(JSON.stringify(real));
        bad.lods[0].cols = 3;
        expect(parseManifest(bad)).toBeNull();
    });
    it('rebuilds the same lattice as the bake tool (grid)', () => {
        for (const [i, margin] of [[0, 400], [1, 1600], [2, 5000]]) {
            const g = grid(manifest.bounds, margin, lods[i].pxPerUnit);
            expect(g).toMatchObject({ x: lods[i].x, y: lods[i].y, cols: lods[i].cols, rows: lods[i].rows });
        }
    });
    it('builds tile names and versioned urls', () => {
        expect(tileName(1, 3, 4)).toBe('lod1/t_3_4.webp');
        expect(tileUrl('http://h', 'walled_town', 0, 2, 5, manifest.inputHash)).toBe(`http://h/maps/walled_town/walled_town.bake/lod0/t_2_5.webp?v=${manifest.inputHash.slice(0, 12)}`);
        // the manifest's own tile list agrees with the pattern
        expect(real.lods[0].tiles[1 * 14 + 2]).toBe(tileName(0, 2, 1));
    });
});

describe('chooseLod', () => {
    it('takes the coarsest LOD whose px per unit x slack covers the need', () => {
        expect(chooseLod(lods, 2.0)).toBe(0);      // nothing is sharp enough: finest
        expect(chooseLod(lods, 1.0)).toBe(0);
        expect(chooseLod(lods, 0.62)).toBe(1);     // 0.5 * 1.25 = 0.625 >= 0.62
        expect(chooseLod(lods, 0.63)).toBe(0);
        expect(chooseLod(lods, 0.25)).toBe(2);     // 0.2 * 1.25
        expect(chooseLod(lods, 0.1)).toBe(2);
    });
    it('keeps the current LOD inside the hysteresis band', () => {
        // ideal 1 at need 0.62; current 0 (finer) stays until clearly not needed
        expect(chooseLod(lods, 0.6, 0)).toBe(0);
        expect(chooseLod(lods, 0.5, 0)).toBe(1);
        // current 1 (coarser than ideal 0) tolerated a little past its limit
        expect(chooseLod(lods, 0.66, 1)).toBe(1);
        expect(chooseLod(lods, 0.8, 1)).toBe(0);
        expect(chooseLod(lods, 0.3, 99)).toBe(1);
    });
});

describe('tilesInView', () => {
    it('returns row-major indices of the tiles touched by the padded view, clipped to the lattice', () => {
        const lod = lods[0]; // x=-3072, y=-3584, tile 512, 14 x 13
        const out = tilesInView(lod, { x: 0, y: 0, w: 100, h: 100 }, 0);
        expect(out).toEqual([7 * 14 + 6]); // (0 - -3072)/512 = 6, (0 - -3584)/512 = 7
        const padded = tilesInView(lod, { x: 0, y: 0, w: 100, h: 100 }, 200);
        expect(padded.length).toBe(countTilesInView(lod, { x: 0, y: 0, w: 100, h: 100 }, 200));
        expect(padded).toContain(7 * 14 + 6);
        const clipped = tilesInView(lod, { x: -99999, y: -99999, w: 300000, h: 300000 }, 0);
        expect(clipped.length).toBe(14 * 13);
        expect(tilesInView(lod, { x: 99999, y: 0, w: 10, h: 10 }, 0)).toEqual([]);
    });
    it('reuses the output array', () => {
        const buf = [9, 9, 9];
        const out = tilesInView(lods[2], { x: 0, y: 0, w: 10, h: 10 }, 0, buf);
        expect(out).toBe(buf);
        expect(buf.length).toBe(1);
    });
});

describe('tileAt / tilesThatFit', () => {
    it('finds the tile of a point and -1 outside', () => {
        const lod = lods[0];
        expect(tileAt(lod, -3072, -3584)).toBe(0);
        expect(tileAt(lod, -3072 + 513, -3584)).toBe(1);
        expect(tileAt(lod, lod.x + lod.w - 1, lod.y + lod.h - 1)).toBe(14 * 13 - 1);
        expect(tileAt(lod, lod.x - 1, 0)).toBe(-1);
        expect(tileAt(lod, lod.x + lod.w, 0)).toBe(-1);
    });
    it('counts RGBA tiles in the budget', () => {
        expect(tilesThatFit(48 * 1024 * 1024)).toBe(48);
    });
});
