import { describe, it, expect } from 'vitest';
import { MessageRouter } from '../../src/net/router.js';
import { RequestSlot } from '../../src/net/requestSlot.js';

const quietLog = () => ({ errors: [], error(...a) { this.errors.push(a); }, warn() {}, log() {} });

describe('MessageRouter', () => {
    it('runs several handlers per type in order and ignores unknown types', () => {
        const router = new MessageRouter({ log: quietLog() });
        const seen = [];
        router.on('A', (payload) => seen.push('a1:' + payload.x));
        router.on('A', () => seen.push('a2'));
        expect(router.dispatch({ type: 'A', payload: { x: 1 } })).toBe(true);
        expect(seen).toEqual(['a1:1', 'a2']);
        expect(router.dispatch({ type: 'Unknown' })).toBe(false);
        expect(router.dispatch({})).toBe(false);
        expect(router.dispatch(null)).toBe(false);
        expect(router.has('A')).toBe(true);
        expect(router.has('B')).toBe(false);
    });

    it('hands handlers the payload and the whole envelope', () => {
        const router = new MessageRouter();
        let got;
        router.on('Pong', (payload, msg) => { got = { payload, msg }; });
        const msg = { type: 'Pong', serverTime: 5 };
        router.dispatch(msg);
        expect(got.payload).toBeUndefined();
        expect(got.msg).toBe(msg);
        router.on('SkillCatalog', (payload) => { got = payload; });
        router.dispatch({ type: 'SkillCatalog', payload: [{ templateId: 1 }] });
        expect(got).toEqual([{ templateId: 1 }]);
    });

    it('strips null fields before the handlers see the packet', () => {
        const router = new MessageRouter();
        const seen = [];
        router.on('Inventory', (payload) => seen.push(payload));
        router.dispatch({ type: 'Inventory', payload: { items: [{ objectId: 1, slot: null, itemStats: null }], stats: null } });
        const item = seen[0].items[0];
        expect('slot' in item).toBe(false);
        expect(item.slot ?? '').toBe('');
        expect('stats' in seen[0]).toBe(false);
    });

    it('a throwing handler is logged and does not stop the others or the caller', () => {
        const log = quietLog();
        const router = new MessageRouter({ log });
        const seen = [];
        router.on('X', () => { throw new Error('boom'); });
        router.on('X', () => seen.push('second'));
        expect(() => router.dispatch({ type: 'X' })).not.toThrow();
        expect(seen).toEqual(['second']);
        expect(log.errors).toHaveLength(1);
    });

    it('on() returns an unsubscribe function', () => {
        const router = new MessageRouter();
        const seen = [];
        const off = router.on('X', () => seen.push(1));
        router.dispatch({ type: 'X' });
        off();
        expect(router.dispatch({ type: 'X' })).toBe(false);
        expect(seen).toEqual([1]);
    });
});

describe('RequestSlot', () => {
    it('resolves and rejects once', async () => {
        const slot = new RequestSlot();
        const p = slot.begin();
        queueMicrotask(() => slot.resolve('hi'));
        const r = await p;
        expect(r).toEqual({ ok: true, value: 'hi', error: '' });
        expect(slot.pending).toBe(false);
        slot.resolve('late'); // no pending request: ignored

        const p2 = slot.begin();
        queueMicrotask(() => slot.reject('connection closed', true));
        const r2 = await p2;
        expect(r2.ok).toBe(false);
        expect(r2.error).toBe('connection closed');
        expect(r2.offline).toBe(true);
    });

    it('a second begin() fails the first request as superseded', async () => {
        const slot = new RequestSlot();
        const first = slot.begin();
        const second = slot.begin();
        expect((await first).error).toBe('superseded');
        slot.resolve(1);
        expect((await second).ok).toBe(true);
    });
});
