import { describe, it, expect } from 'vitest';
import { ArtStore, Status, COMPOSE_PER_FRAME, RETRY_MS, MAX_TRIES } from '../../src/world/art.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

function harness({ fail = new Set() } = {}) {
    const registered = [];
    const composed = [];
    const renderer = {
        registerTexture: (id, src, opts) => registered.push({ id, w: src.width, h: src.height, opts }),
        compose: (id, layers) => { composed.push({ id, layers }); return { id }; },
    };
    let inFlight = 0;
    let maxSeen = 0;
    const gates = [];
    const loadImage = (url) => new Promise((resolve, reject) => {
        inFlight++;
        maxSeen = Math.max(maxSeen, inFlight);
        gates.push(() => {
            inFlight--;
            if (fail.has(url)) reject(new Error('boom'));
            else resolve({ width: 40, height: 60, close() {} });
        });
    });
    let t = 0;
    const store = new ArtStore({ renderer, origin: 'http://static', loadImage, now: () => t });
    return { store, registered, composed, gates, advance: (ms) => { t += ms; }, maxSeen: () => maxSeen };
}

describe('ArtStore', () => {
    it('resolves root-relative links against the static origin and registers the sprite with a bottom-centre pivot', async () => {
        const h = harness();
        const rec = h.store.get('/art-cache/a.png', '');
        expect(rec.ready).toBe(false);
        await flush();
        h.gates.shift()();
        await flush();
        expect(rec.ready).toBe(true);
        expect(h.registered[0]).toMatchObject({ w: 40, h: 60, opts: { pivotX: 20, pivotY: 60 } });
        expect(rec.sprite.url).toBe('http://static/art-cache/a.png');
    });

    it('never has more than 3 fetches in flight and drains the queue', async () => {
        const h = harness();
        const recs = [];
        for (let i = 0; i < 10; i++) recs.push(h.store.get(`/art-cache/${i}.png`));
        await flush();
        expect(h.maxSeen()).toBe(3);
        for (let round = 0; round < 20 && recs.some((r) => !r.ready); round++) {
            while (h.gates.length) h.gates.shift()();
            await flush();
        }
        expect(recs.every((r) => r.ready)).toBe(true);
        expect(h.maxSeen()).toBe(3);
    });

    it('retries a failed fetch after 3 s and gives up after the third failure', async () => {
        const h = harness({ fail: new Set(['http://static/art-cache/bad.png']) });
        const warn = console.warn;
        console.warn = () => {};
        try {
            const rec = h.store.get('/art-cache/bad.png');
            for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
                await flush();
                h.gates.shift()();
                await flush();
                if (attempt < MAX_TRIES - 1) {
                    expect(rec.sprite.status).toBe(Status.RETRY);
                    h.store.get('/art-cache/bad.png');
                    expect(h.gates).toHaveLength(0); // not yet due
                    h.advance(RETRY_MS + 1);
                    h.store.get('/art-cache/bad.png');
                    await flush();
                    expect(h.gates).toHaveLength(1);
                }
            }
            expect(rec.failed).toBe(true);
            h.advance(100000);
            h.store.get('/art-cache/bad.png');
            await flush();
            expect(h.gates).toHaveLength(0);
        } finally {
            console.warn = warn;
        }
    });

    it('composes the halo once per colour, within the per-frame budget, and returns the bare sprite until then', async () => {
        const h = harness();
        const rec = h.store.get('/art-cache/a.png', '/art-cache/a_blob.png');
        await flush();
        while (h.gates.length) h.gates.shift()();
        await flush();
        while (h.gates.length) h.gates.shift()();
        await flush();
        // The blob must be drawn into a canvas: stub the canvas factory the store uses.
        globalThis.OffscreenCanvas = class { constructor(w, h2) { this.width = w; this.height = h2; } getContext() { return { drawImage() {} }; } };
        try {
            h.store.beginFrame();
            const colors = [0xaa3333, 0x3a9451, 0xb8960c];
            const ids = colors.map((c) => h.store.haloFrame(rec, c));
            expect(h.composed).toHaveLength(COMPOSE_PER_FRAME);
            expect(ids[2]).toBe(rec.sprite.id); // over budget: the bare sprite this frame
            expect(h.store.haloFrame(rec, colors[0])).toBe(ids[0]); // cached, no new compose
            expect(h.composed).toHaveLength(COMPOSE_PER_FRAME);
            h.store.beginFrame();
            expect(h.store.haloFrame(rec, colors[2])).not.toBe(rec.sprite.id);
            expect(h.composed[0].layers[0].tint).toBe(colors[0]);
            expect(h.composed[0].layers[1].id).toBe(rec.sprite.id);
            // The blob frame is centred on the sprite: pivot y = blob height / 2 + sprite height / 2.
            const blob = h.registered.find((r) => r.id.startsWith('blob:'));
            expect(blob.opts.pivotY).toBe(blob.h / 2 + 30);
        } finally {
            delete globalThis.OffscreenCanvas;
        }
    });
});
