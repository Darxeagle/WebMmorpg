import { describe, it, expect } from 'vitest';
import { TileCache } from '../../src/bake/tileCache.js';

describe('TileCache', () => {
    it('evicts the least recently used entries first, never the protected ones', () => {
        const c = new TileCache(300);
        c.put('a', 1, 100);
        c.put('b', 2, 100);
        c.put('c', 3, 100);
        expect(c.totalBytes).toBe(300);
        c.get('a'); // a is now the newest
        c.put('d', 4, 100);
        const gone = [];
        expect(c.trim(new Set(['b']), (k) => gone.push(k))).toBe(1);
        expect(gone).toEqual(['c']);
        expect(c.has('b')).toBe(true);
        expect(c.totalBytes).toBe(300);
    });
    it('does nothing under the cap and keeps going until it fits', () => {
        const c = new TileCache(250);
        for (let i = 0; i < 5; i++) c.put(i, i, 100);
        const gone = [];
        c.trim(null, (k) => gone.push(k));
        expect(gone).toEqual([0, 1, 2]);
        expect(c.size).toBe(2);
    });
    it('replaces a key without double counting, peek keeps recency, clear reports', () => {
        const c = new TileCache(1000);
        c.put('a', 1, 100);
        c.put('a', 2, 150);
        expect(c.totalBytes).toBe(150);
        c.put('b', 3, 10);
        expect(c.peek('a')).toBe(2);
        const order = [];
        c.clear((k) => order.push(k));
        expect(order).toEqual(['a', 'b']);
        expect(c.totalBytes).toBe(0);
    });
});
