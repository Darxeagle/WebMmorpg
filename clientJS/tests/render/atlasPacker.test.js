import { describe, it, expect } from 'vitest';
import { ShelfPacker } from '../../src/render/atlasPacker.js';

describe('ShelfPacker', () => {
    it('packs rects without overlap inside the page', () => {
        const p = new ShelfPacker(256, 256, 2);
        const rects = [];
        let seed = 7;
        const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
        for (let i = 0; i < 80; i++) {
            const w = 8 + Math.floor(rnd() * 40);
            const h = 8 + Math.floor(rnd() * 40);
            const pos = p.add(w, h);
            if (pos) rects.push({ x: pos.x, y: pos.y, w, h });
        }
        expect(rects.length).toBeGreaterThan(20);
        for (const r of rects) {
            expect(r.x + r.w).toBeLessThanOrEqual(256);
            expect(r.y + r.h).toBeLessThanOrEqual(256);
        }
        for (let i = 0; i < rects.length; i++) {
            for (let j = i + 1; j < rects.length; j++) {
                const a = rects[i], b = rects[j];
                const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
                expect(overlap).toBe(false);
            }
        }
    });
    it('returns null when full or too big', () => {
        const p = new ShelfPacker(64, 64, 0);
        expect(p.add(65, 10)).toBeNull();
        expect(p.add(64, 64)).toEqual({ x: 0, y: 0 });
        expect(p.add(1, 1)).toBeNull();
    });
});
