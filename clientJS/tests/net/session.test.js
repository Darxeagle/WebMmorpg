// Session: config + auth + socket + router + commands + clock, against the in-memory fake server.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { CONNECT_TIMEOUT_MS, LOBBY_PACKETS } from '../../src/net/session.js';
import { makeSession } from './testSession.js';

async function flush() {
    await vi.advanceTimersByTimeAsync(0);
}

describe('Session', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
        vi.setSystemTime(1_800_000_000_000);
    });
    afterEach(() => { vi.useRealTimers(); });

    it('wires the parts together', () => {
        const { session } = makeSession();
        expect(session.config.wsUrl).toBe('ws://localhost:5000/ws');
        expect(session.commands.isOpen()).toBe(false);
        expect(session.state).toBe('idle');
        expect(session.router).toBeDefined();
        expect(session.clock).toBe(session.net.clock);
        expect(LOBBY_PACKETS.has('AuthResult')).toBe(true);
    });

    it('connects, authenticates with the stored session and lists the characters', async () => {
        const { server, session } = makeSession({ skew: 12345 });
        const states = [];
        session.on('connectionState', (s) => states.push(s));
        const pending = session.connectAndListCharacters();
        await flush();
        const res = await pending;
        expect(res).toEqual({ ok: true, characters: [{ id: 7, name: 'Hero', level: 3 }], error: '', offline: false });
        expect(server.socket.url).toBe('ws://localhost:5000/ws');
        expect(server.socket.sent[0]).toEqual({ type: 'Auth', payload: { accessToken: 'tok', sessionId: 'sid' } });
        expect(server.socket.sent[1]).toEqual({ type: 'RequestCharacterList' });
        expect(session.clock.offset).toBe(12345);
        expect(session.wasConnected).toBe(true);
        expect(session.state).toBe('lobby');
        expect(states).toEqual(['connecting', 'lobby']);
    });

    it('a rejected session is a server answer, not an offline failure', async () => {
        const { session } = makeSession({ acceptSession: () => false });
        const pending = session.connectAndListCharacters();
        await flush();
        expect(await pending).toEqual({ ok: false, characters: [], error: 'invalid session', offline: false });
        expect(session.wasConnected).toBe(false);
        expect(session.state).toBe('idle');
    });

    it('an unreachable server is offline', async () => {
        const { session } = makeSession({ refuse: true });
        const pending = session.connect();
        await flush();
        expect(await pending).toEqual({ ok: false, error: 'connection closed', offline: true });
    });

    it('a server that never answers times out after 10 s', async () => {
        const { server, session } = makeSession({ hang: true });
        const pending = session.connect();
        await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS - 1);
        let settled = false;
        pending.then(() => { settled = true; });
        await flush();
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(await pending).toEqual({ ok: false, error: 'connection timed out', offline: true });
        expect(server.socket.readyState).toBeGreaterThanOrEqual(2); // our side closed it
    });

    it('createCharacter resolves with the result packet (nulls stripped), duplicate names fail', async () => {
        const { session } = makeSession();
        const p = session.connectAndListCharacters();
        await flush();
        await p;
        let created = session.createCharacter('Newbie');
        await flush();
        let res = await created;
        expect(res.ok).toBe(true);
        expect(res.value.success).toBe(true);
        expect('message' in res.value).toBe(false);
        expect(res.value.character).toMatchObject({ name: 'Newbie', level: 1 });

        created = session.createCharacter('Newbie');
        await flush();
        res = await created;
        expect(res.value).toMatchObject({ success: false, message: 'name is already taken' });

        const list = session.requestCharacterList();
        await flush();
        expect((await list).value.map((c) => c.name)).toEqual(['Hero', 'Newbie']);
    });

    it('enterGame: SelectCharacter, characterSelected BEFORE the burst, then Spawned (no clientTime) and the burst reaches the router', async () => {
        const burst = [
            { type: 'PlayerSpawn', payload: { objectId: 7, name: 'Hero', pos: { x: 1, y: 2, z: 0 }, description: null } },
            { type: 'GoldUpdate', payload: { gold: 50 } },
        ];
        const { server, session } = makeSession({ burst, mapId: 'walled_town' });
        const p0 = session.connectAndListCharacters();
        await flush();
        await p0;

        const order = [];
        session.on('characterSelected', (info) => order.push(['selected', info]));
        session.on('spawned', (info) => order.push(['spawned', info]));
        session.router.on('PlayerSpawn', (payload, msg) => order.push(['PlayerSpawn', payload, msg.type]));
        session.router.on('GoldUpdate', (payload) => order.push(['GoldUpdate', payload.gold]));

        // a nearby spawn that lands BEFORE the character is selected is dropped
        server.socket.push({ type: 'PlayerSpawn', payload: { objectId: 99 } });
        expect(order).toEqual([]);

        const entering = session.enterGame(7);
        await flush();
        const res = await entering;
        expect(res).toEqual({ ok: true, characterId: 7, mapId: 'walled_town', error: '' });
        expect(server.socket.last('SelectCharacter').payload).toEqual({ characterId: 7 });
        expect(server.socket.last('Spawned')).toEqual({ type: 'Spawned' });
        // (the fake server answers synchronously, so 'spawned' may come after the burst here; 'selected' always comes first)
        expect(order.map((o) => o[0]).sort()).toEqual(['GoldUpdate', 'PlayerSpawn', 'selected', 'spawned']);
        expect(order[0][0]).toBe('selected');
        expect(order[0][1]).toEqual({ characterId: 7, mapId: 'walled_town', isGuest: false, isTelegram: false });
        const spawn = order.find((o) => o[0] === 'PlayerSpawn');
        expect(spawn[1]).toEqual({ objectId: 7, name: 'Hero', pos: { x: 1, y: 2, z: 0 } }); // null description stripped
        expect(spawn[2]).toBe('PlayerSpawn');
        expect(session.inGame).toBe(true);
        expect(session.characterId).toBe(7);
        expect(session.state).toBe('inGame');
        // game commands now go out
        expect(session.commands.moveTo(5, 6)).toBe(true);
        expect(server.socket.last('MoveRequest').payload.dest).toEqual({ x: 5, y: 6, z: 0 });
        expect(server.socket.last('MoveRequest').clientTime).toBe(session.clock.now());
    });

    it('an unknown character is refused and nothing starts', async () => {
        const { server, session } = makeSession();
        const p0 = session.connectAndListCharacters();
        await flush();
        await p0;
        const entering = session.enterGame(404);
        await flush();
        expect(await entering).toEqual({ ok: false, characterId: null, mapId: '', error: 'character not found' });
        expect(session.inGame).toBe(false);
        expect(server.socket.last('Spawned')).toBeUndefined();
    });

    it('SessionReplaced is delivered, flagged, and stops being a reconnect candidate', async () => {
        const { server, session } = makeSession();
        const p0 = session.connectAndListCharacters();
        await flush();
        await p0;
        const reasons = [];
        session.on('sessionReplaced', (r) => reasons.push(r));
        server.socket.push({ type: 'SessionReplaced', payload: { reason: 'other login' } });
        expect(reasons).toEqual(['other login']);
        expect(session.replaced).toBe(true);
    });

    it('an AuthResult failure on an authenticated socket is sessionRejected', async () => {
        const { server, session } = makeSession();
        const p0 = session.connectAndListCharacters();
        await flush();
        await p0;
        const rejected = [];
        session.on('sessionRejected', (m) => rejected.push(m));
        server.socket.push({ type: 'AuthResult', success: false, message: 'session expired' });
        expect(rejected).toEqual(['session expired']);
    });

    it('a drop fails pending requests as offline and emits connectionClosed(false); closeConnection is intentional', async () => {
        const { server, session } = makeSession();
        const p0 = session.connect();
        await flush();
        await p0;
        const closes = [];
        session.on('connectionClosed', (i) => closes.push(i));
        server.mute = true;
        const list = session.requestCharacterList();
        server.socket.serverClose(1006);
        expect(await list).toMatchObject({ ok: false, error: 'connection closed', offline: true });
        expect(closes).toEqual([false]);
        expect(session.state).toBe('idle');

        const p1 = session.connect();
        await flush();
        await p1;
        session.closeConnection();
        await flush();
        expect(closes).toEqual([false, true]);
        expect(session.wasConnected).toBe(false);
    });

    it('requests on a closed socket fail at once instead of hanging', async () => {
        const { session } = makeSession();
        expect(await session.requestCharacterList()).toMatchObject({ ok: false, error: 'not connected', offline: true });
        expect(await session.enterGame(7)).toMatchObject({ ok: false });
    });

    it('a page waking up pings at once (for a fresh clock sample and to notice a dead socket)', async () => {
        const listeners = {};
        const doc = { visibilityState: 'hidden', addEventListener: (t, f) => { listeners[t] = f; }, removeEventListener() {} };
        const win = { addEventListener: (t, f) => { listeners[t] = f; }, removeEventListener() {} };
        const { server, session } = makeSession({}, { env: { window: win, document: doc } });
        const p0 = session.connect();
        await flush();
        await p0;
        expect(server.framesOfType('Ping')).toHaveLength(0);
        listeners.visibilitychange(); // still hidden: nothing
        expect(server.framesOfType('Ping')).toHaveLength(0);
        doc.visibilityState = 'visible';
        listeners.visibilitychange();
        expect(server.framesOfType('Ping')).toHaveLength(1);
        listeners.online();
        expect(server.framesOfType('Ping')).toHaveLength(2);
    });

    it('dispose detaches the wake listeners and closes the connection', async () => {
        const removed = [];
        const doc = { addEventListener() {}, removeEventListener: (t) => removed.push(t) };
        const win = { addEventListener() {}, removeEventListener: (t) => removed.push(t) };
        const { session } = makeSession({}, { env: { window: win, document: doc } });
        session.dispose();
        expect(removed.sort()).toEqual(['online', 'visibilitychange']);
    });
});
