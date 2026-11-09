import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Clock } from '../../src/net/clock.js';
import { NetworkClient, PING_INTERVAL_MS } from '../../src/net/networkClient.js';
import { createFakeServer } from './fakeServer.js';

const URL_WS = 'ws://localhost:5000/ws';
const quietLog = () => ({ warns: [], logs: [], warn(m) { this.warns.push(m); }, log(m) { this.logs.push(m); }, error() {} });

async function flush() {
    await vi.advanceTimersByTimeAsync(0);
}

describe('NetworkClient', () => {
    let server;
    let net;
    let events;

    function track(client) {
        events = [];
        client.on('connected', () => events.push(['connected']));
        client.on('message', (m) => events.push(['message', m.type]));
        client.on('closed', (i) => events.push(['closed', i]));
    }

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
        vi.setSystemTime(1_800_000_000_000);
        server = createFakeServer({ skew: 5000 });
        net = new NetworkClient({ WebSocketImpl: server.WebSocketImpl, log: quietLog() });
        track(net);
    });
    afterEach(() => { vi.useRealTimers(); });

    it('connects, emits connected, sends and receives frames', async () => {
        expect(net.isOpen()).toBe(false);
        expect(net.send({ type: 'X' })).toBe(false); // not open: a silent no-op
        net.connect(URL_WS);
        await flush();
        expect(net.isOpen()).toBe(true);
        expect(events).toEqual([['connected']]);
        expect(server.socket.url).toBe(URL_WS);

        expect(net.authOverWs('tok', 'sid')).toBe(true);
        await flush();
        expect(server.socket.sent[0]).toEqual({ type: 'Auth', payload: { accessToken: 'tok', sessionId: 'sid' } });
        expect(events).toContainEqual(['message', 'AuthResult']);
    });

    it('lobby packets carry no clientTime', async () => {
        net.connect(URL_WS);
        await flush();
        net.authOverWs('t', 's');
        net.requestCharacterList();
        net.createCharacter('Hero');
        net.selectCharacter(7.0);
        const types = server.socket.sent.map((m) => m.type);
        expect(types).toEqual(['Auth', 'RequestCharacterList', 'CreateCharacter', 'SelectCharacter']);
        expect(server.socket.sent.every((m) => !('clientTime' in m))).toBe(true);
        expect(JSON.stringify(server.socket.sent[3])).toBe('{"type":"SelectCharacter","payload":{"characterId":7}}');
    });

    it('parses JSON frames, strips nulls, ignores garbage and non-objects', async () => {
        net.connect(URL_WS);
        await flush();
        const got = [];
        net.on('message', (m) => got.push(m));
        server.socket.pushRaw('not json');
        server.socket.pushRaw('[1,2]');
        server.socket.pushRaw('"str"');
        server.socket.pushRaw('null');
        server.socket.pushRaw(JSON.stringify({ type: 'Inventory', payload: { items: [{ objectId: 1, slot: null }], stats: null } }));
        expect(got).toHaveLength(1);
        expect('slot' in got[0].payload.items[0]).toBe(false);
        expect('stats' in got[0].payload).toBe(false);
    });

    it('starts pinging every 3 s only after a successful AuthResult; the Pong feeds the clock', async () => {
        net.connect(URL_WS);
        await flush();
        await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS * 2);
        expect(server.framesOfType('Ping')).toHaveLength(0); // not authenticated yet

        net.authOverWs('tok', 'sid');
        await flush();
        // AuthResult carried serverTime: the clock is already on the server's time (skew 5 s)
        expect(net.clock.offset).toBe(5000);
        await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);
        expect(server.framesOfType('Ping')).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS * 2);
        expect(server.framesOfType('Ping')).toHaveLength(3);
        const ping = server.framesOfType('Ping')[0];
        expect(ping.clientTime).toBeGreaterThan(1e12);
        expect(Number.isInteger(ping.clientTime)).toBe(true);
        expect('payload' in ping).toBe(false);
    });

    it('a failed AuthResult starts no ping', async () => {
        server.acceptSession = () => false;
        net.connect(URL_WS);
        await flush();
        net.authOverWs('bad', 'bad');
        await flush();
        await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS * 3);
        expect(server.framesOfType('Ping')).toHaveLength(0);
    });

    it('measures the round trip of each Pong and keeps the lowest-RTT offset', async () => {
        let local = 1_000_000;
        const clock = new Clock({ now: () => local });
        const manual = new NetworkClient({ WebSocketImpl: server.WebSocketImpl, clock, log: quietLog() });
        server.answerPings = false; // answer by hand
        manual.connect(URL_WS);
        await flush();
        manual.authOverWs('t', 's');
        await flush();
        local += 100; // one more ms of nothing
        manual.pingNow();
        local += 200; // slow round trip
        server.socket.push({ type: 'Pong', serverTime: local + 7000 });
        expect(clock.offset).toBe(7000);
        manual.pingNow();
        local += 20; // fast round trip, offset 6990
        server.socket.push({ type: 'Pong', serverTime: local + 6990 });
        expect(clock.offset).toBe(6990);
        manual.pingNow();
        local += 400; // slow again: ignored
        server.socket.push({ type: 'Pong', serverTime: local + 9000 });
        expect(clock.offset).toBe(6990);
    });

    it('pingNow works for the visibility wake-up and fails quietly when closed', async () => {
        expect(net.pingNow()).toBe(false);
        net.connect(URL_WS);
        await flush();
        net.authOverWs('t', 's');
        expect(net.pingNow()).toBe(true);
        expect(server.framesOfType('Ping')).toHaveLength(1);
    });

    it('an unexpected close emits closed(false) and stops the ping', async () => {
        net.connect(URL_WS);
        await flush();
        net.authOverWs('t', 's');
        await flush();
        server.socket.serverClose(1006);
        expect(events.at(-1)).toEqual(['closed', false]);
        expect(net.isOpen()).toBe(false);
        await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS * 3);
        expect(server.framesOfType('Ping')).toHaveLength(0);
    });

    it('disconnect() is an intentional close, emitted exactly once', async () => {
        net.connect(URL_WS);
        await flush();
        net.disconnect();
        await flush();
        expect(events.filter((e) => e[0] === 'closed')).toEqual([['closed', true]]);
        net.disconnect(); // nothing to close: no second event
        await flush();
        expect(events.filter((e) => e[0] === 'closed')).toHaveLength(1);
    });

    it('a refused connection reports closed(false) without ever being connected', async () => {
        server.refuse = true;
        net.connect(URL_WS);
        await flush();
        expect(events).toEqual([['closed', false]]);
    });

    it('a constructor that throws surfaces as an unexpected close', async () => {
        const broken = new NetworkClient({ WebSocketImpl: class { constructor() { throw new Error('bad url'); } }, log: quietLog() });
        track(broken);
        expect(broken.connect('nonsense')).toBe(false);
        await flush();
        expect(events).toEqual([['closed', false]]);
    });

    it('connecting again drops the old socket silently (no stale events)', async () => {
        net.connect(URL_WS);
        await flush();
        const old = server.socket;
        net.connect(URL_WS);
        await flush();
        expect(old.readyState).toBeGreaterThanOrEqual(2);
        expect(events.filter((e) => e[0] === 'closed')).toHaveLength(0);
        old.pushRaw(JSON.stringify({ type: 'Late' })); // closed socket: ignored by the fake
        expect(net.isOpen()).toBe(true);
        expect(server.sockets).toHaveLength(2);
    });

    it('refuses to send a frame of 8 KB or more', async () => {
        const log = quietLog();
        net = new NetworkClient({ WebSocketImpl: server.WebSocketImpl, log });
        net.connect(URL_WS);
        await flush();
        net.authOverWs('t', 's');
        expect(net.send({ type: 'ChatMessage', payload: { text: 'x'.repeat(9000) } })).toBe(false);
        expect(server.framesOfType('ChatMessage')).toHaveLength(0);
        expect(log.warns).toHaveLength(1);
        expect(net.send({ type: 'ChatMessage', payload: { text: 'x'.repeat(100) } })).toBe(true);
        expect(server.oversized).toHaveLength(0);
    });

    it('trace mode logs packet types but never Ping/Pong noise or auth payloads', async () => {
        const log = quietLog();
        net = new NetworkClient({ WebSocketImpl: server.WebSocketImpl, log, trace: true });
        net.connect(URL_WS);
        await flush();
        net.authOverWs('SECRET-TOKEN', 'SECRET-SID');
        log.logs.length = 0;
        net.pingNow();
        server.socket.push({ type: 'Pong', serverTime: 1 });
        expect(log.logs.some((l) => l.includes('Ping') || l.includes('Pong'))).toBe(false);
        net.requestCharacterList();
        expect(log.logs.some((l) => l.includes('RequestCharacterList'))).toBe(true);
        net.authOverWs('SECRET-TOKEN', 'SECRET-SID');
        expect(log.logs.some((l) => l.includes('Auth'))).toBe(true);
        expect(log.logs.join('\n')).not.toContain('SECRET');
    });

    it('uses the global WebSocket when none is injected', async () => {
        const original = globalThis.WebSocket;
        globalThis.WebSocket = server.WebSocketImpl;
        try {
            const viaGlobal = new NetworkClient({ log: quietLog() });
            viaGlobal.connect(URL_WS);
            await flush();
            expect(viaGlobal.isOpen()).toBe(true);
        } finally {
            globalThis.WebSocket = original;
        }
    });
});
