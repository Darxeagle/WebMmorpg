import { describe, it, expect } from 'vitest';
import { assetUrl, fetchJson, fetchBitmap } from '../../src/net/assets.js';
import { tileUrl } from '../../src/bake/manifest.js';
import { httpTileLoad } from '../../src/bake/tileLoader.js';

describe('assetUrl', () => {
    it('joins a root-relative or plain path to the base with exactly one slash', () => {
        expect(assetUrl('http://s.test', '/art-cache/x.png')).toBe('http://s.test/art-cache/x.png');
        expect(assetUrl('http://s.test/', '/art-cache/x.png')).toBe('http://s.test/art-cache/x.png');
        expect(assetUrl('http://s.test//', 'art-cache/x.png')).toBe('http://s.test/art-cache/x.png');
    });

    it('leaves an absolute link (any scheme) and a baseless path alone', () => {
        expect(assetUrl('http://s.test', 'https://cdn.test/a.png')).toBe('https://cdn.test/a.png');
        expect(assetUrl('http://s.test', 'data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
        expect(assetUrl('', '/maps/a.json')).toBe('/maps/a.json');
        expect(assetUrl(undefined, '/maps/a.json')).toBe('/maps/a.json');
    });

    it('tile URLs use the same rule and keep the ?v= hash', () => {
        expect(tileUrl('http://s.test/', 'm', 0, 1, 2, 'abcdef0123456789')).toBe('http://s.test/maps/m/m.bake/lod0/t_1_2.webp?v=abcdef012345');
    });
});

describe('fetchJson / fetchBitmap', () => {
    const answer = (ok, body) => async () => ({ ok, status: ok ? 200 : 404, json: async () => body, blob: async () => 'blob' });

    it('parse the answer, and throw on a non-OK one naming the status and the URL', async () => {
        expect(await fetchJson('/a.json', answer(true, { a: 1 }))).toEqual({ a: 1 });
        await expect(fetchJson('/a.json', answer(false))).rejects.toThrow('HTTP 404 for /a.json');
        expect(await fetchBitmap('/a.png', answer(true), undefined, (b) => `decoded:${b}`)).toBe('decoded:blob');
        await expect(fetchBitmap('/a.png', answer(false), undefined, () => 1)).rejects.toThrow('HTTP 404');
    });

    it('passes the init (an abort signal) on only when there is one', async () => {
        const calls = [];
        const fetchFn = async (...a) => { calls.push(a); return { ok: true, json: async () => ({}) }; };
        await fetchJson('/a', fetchFn);
        await fetchJson('/b', fetchFn, { signal: 's' });
        expect(calls).toEqual([['/a'], ['/b', { signal: 's' }]]);
    });

    it('the tile loader decodes through the same path', async () => {
        const load = httpTileLoad((t) => `/t${t.col}`, answer(true), (b) => `bmp:${b}`);
        expect(await load({ lod: 0, col: 3, row: 0 }, null)).toBe('bmp:blob');
    });
});
