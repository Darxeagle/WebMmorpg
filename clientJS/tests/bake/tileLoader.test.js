import { describe, it, expect } from 'vitest';
import { TileLoader } from '../../src/bake/tileLoader.js';

/** A fake load: each call returns a promise the test resolves or rejects by hand; aborts reject like fetch. */
function fakeLoad() {
    const calls = [];
    const load = (task, signal) => new Promise((resolve, reject) => {
        const call = { task, signal, resolve, reject, closed: false };
        calls.push(call);
        if (signal) signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
    return { calls, load };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const img = () => ({ closed: false, close() { this.closed = true; } });

function frame(loader, wants) {
    loader.beginFrame();
    for (const [key, prio] of wants) loader.want(key, prio, 0, key, 0);
    loader.endFrame();
}

describe('TileLoader', () => {
    it('runs at most 6 loads, highest priority first', async () => {
        const f = fakeLoad();
        const l = new TileLoader({ load: f.load });
        frame(l, [[1, 9], [2, 8], [3, 7], [4, 6], [5, 5], [6, 4], [7, 3], [8, 2], [9, 1]]);
        expect(l.inFlight).toBe(6);
        expect(f.calls.map((c) => c.task.key)).toEqual([9, 8, 7, 6, 5, 4]);
        f.calls[0].resolve(img());
        await tick();
        expect(l.inFlight).toBe(6); // the next queued one started
        expect(f.calls[6].task.key).toBe(3);
    });

    it('hands finished tiles out one at a time, best priority first', async () => {
        const f = fakeLoad();
        const l = new TileLoader({ load: f.load });
        frame(l, [[1, 5], [2, 1], [3, 3]]);
        f.calls.forEach((c) => c.resolve(img()));
        await tick();
        expect(l.takeReady().key).toBe(2);
        expect(l.takeReady().key).toBe(3);
        expect(l.takeReady().key).toBe(1);
        expect(l.takeReady()).toBeNull();
    });

    it('aborts loads that are no longer wanted and closes images that arrive late', async () => {
        const f = fakeLoad();
        const l = new TileLoader({ load: f.load });
        frame(l, [[1, 1], [2, 2]]);
        frame(l, [[2, 1]]);
        expect(f.calls[0].signal.aborted).toBe(true);
        expect(f.calls[1].signal.aborted).toBe(false);
        await tick();
        expect(l.stats.cancelled).toBe(1);
        expect(l.inFlight).toBe(1);
        const ready = img();
        f.calls[1].resolve(ready);
        await tick();
        // no longer wanted when it was taken: a ready tile that is dropped is closed
        frame(l, []);
        expect(ready.closed).toBe(true);
        expect(l.takeReady()).toBeNull();
    });

    it('drops a queued tile that is not wanted and re-prioritises a wanted one', async () => {
        const f = fakeLoad();
        const l = new TileLoader({ load: f.load, maxInFlight: 1 });
        frame(l, [[1, 1], [2, 5], [3, 6]]);
        expect(f.calls.length).toBe(1);
        frame(l, [[1, 1], [3, 2]]); // 2 is dropped, 3 moves up
        f.calls[0].resolve(img());
        await tick();
        expect(f.calls[1].task.key).toBe(3);
        expect(l.isPending(2)).toBe(false);
    });

    it('retries a failed tile only after the retry delay', async () => {
        const f = fakeLoad();
        let now = 0;
        const l = new TileLoader({ load: f.load, retryMs: 3000, now: () => now });
        frame(l, [[1, 1]]);
        f.calls[0].reject(new Error('404'));
        await tick();
        expect(l.stats.failures).toBe(1);
        frame(l, [[1, 1]]);
        expect(f.calls.length).toBe(1);
        now = 3500;
        frame(l, [[1, 1]]);
        expect(f.calls.length).toBe(2);
    });

    it('reset aborts and closes everything', async () => {
        const f = fakeLoad();
        const l = new TileLoader({ load: f.load });
        frame(l, [[1, 1], [2, 2]]);
        const a = img();
        f.calls[0].resolve(a);
        await tick();
        l.reset();
        expect(a.closed).toBe(true);
        expect(f.calls[1].signal.aborted).toBe(true);
        expect(l.takeReady()).toBeNull();
    });

    it('records the text of the last failure and counts it', async () => {
        const f = fakeLoad();
        const l = new TileLoader({ load: f.load, timeoutMs: 0 });
        frame(l, [[7, 1]]);
        f.calls[0].reject(new TypeError('Failed to fetch'));
        await tick();
        expect(l.stats.failures).toBe(1);
        expect(l.stats.lastError).toBe('lod0 t_7_0: TypeError: Failed to fetch');
    });

    it('aborts a load that never answers, counts a timeout and retries after the delay', async () => {
        const f = fakeLoad();
        let now = 0;
        const l = new TileLoader({ load: f.load, timeoutMs: 20, now: () => now });
        frame(l, [[1, 1]]);
        expect(l.inFlight).toBe(1);
        await new Promise((r) => setTimeout(r, 60));
        expect(f.calls[0].signal.aborted).toBe(true);
        expect(l.inFlight).toBe(0);
        expect(l.stats.timeouts).toBe(1);
        expect(l.stats.failures).toBe(1);
        expect(l.stats.lastError).toMatch(/timed out after 20 ms/);
        now = 4000;
        frame(l, [[1, 1]]);
        expect(f.calls.length).toBe(2); // wanted again after the retry delay
    });

    it('markFailed holds a tile back like a failed load', () => {
        const f = fakeLoad();
        let now = 0;
        const l = new TileLoader({ load: f.load, timeoutMs: 0, now: () => now });
        l.markFailed(5, 'upload exploded');
        expect(l.stats.lastError).toBe('upload exploded');
        frame(l, [[5, 1]]);
        expect(f.calls.length).toBe(0);
        now = 3500;
        frame(l, [[5, 1]]);
        expect(f.calls.length).toBe(1);
    });

});
