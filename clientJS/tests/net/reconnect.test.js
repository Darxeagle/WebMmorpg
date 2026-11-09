// D16: Godot's reconnect flow (new socket + Auth with the stored token + list + SelectCharacter + Spawned), 8 attempts,
// delay min(n, 8) s, SessionReplaced stops it, immediate retry on visibilitychange / online.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MAX_RECONNECT_ATTEMPTS, Reconnector, reconnectDelaySec } from '../../src/net/reconnect.js';
import { makeSession } from './testSession.js';

async function advance(ms) {
    await vi.advanceTimersByTimeAsync(ms);
    await vi.advanceTimersByTimeAsync(0);
}

function fakeEnv() {
    const listeners = {};
    const doc = { visibilityState: 'visible', addEventListener: (t, f) => { listeners[t] = f; }, removeEventListener() {} };
    const win = { addEventListener: (t, f) => { listeners[t] = f; }, removeEventListener() {} };
    return { env: { window: win, document: doc }, listeners, doc };
}

/** A session that is connected and (optionally) in game, with a Reconnector recording its events. */
async function connectedSession({ inGame = true, serverOptions = {}, envBits = fakeEnv() } = {}) {
    const { server, session } = makeSession(serverOptions, { reconnect: true, env: envBits.env });
    const p = session.connectAndListCharacters();
    await advance(0);
    await p;
    if (inGame) {
        const e = session.enterGame(7);
        await advance(0);
        await e;
    }
    const events = [];
    for (const name of ['start', 'attempt', 'recovered', 'gaveUp', 'cancelled']) {
        session.reconnector.on(name, (arg) => events.push(arg === undefined ? name : [name, arg]));
    }
    return { server, session, events, envBits };
}

describe('Reconnector', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
        vi.setSystemTime(1_800_000_000_000);
    });
    afterEach(() => { vi.useRealTimers(); });

    it('delay is min(attempt, 8) seconds and there are 8 attempts', () => {
        expect(MAX_RECONNECT_ATTEMPTS).toBe(8);
        expect([1, 2, 7, 8, 9, 20].map(reconnectDelaySec)).toEqual([1, 2, 7, 8, 8, 8]);
    });

    it('an unexpected drop in game: waits 1 s, re-auths with the stored token, re-enters the same character', async () => {
        const { server, session, events } = await connectedSession();
        const selected = [];
        session.on('characterSelected', (i) => selected.push(i.characterId));

        server.socket.serverClose(1006);
        expect(session.reconnector.active).toBe(true);
        expect(events).toEqual(['start', ['attempt', 1]]);
        await advance(999);
        expect(server.sockets).toHaveLength(1); // still waiting
        await advance(1);

        expect(server.sockets).toHaveLength(2);
        const s2 = server.socket;
        expect(s2.sent[0]).toEqual({ type: 'Auth', payload: { accessToken: 'tok', sessionId: 'sid' } });
        expect(s2.sent.map((m) => m.type)).toEqual(['Auth', 'RequestCharacterList', 'SelectCharacter', 'Spawned']);
        expect(s2.sent[2].payload).toEqual({ characterId: 7 });
        expect(selected).toEqual([7]);
        expect(events.at(-1)).toEqual(['recovered', { reentered: true }]);
        expect(session.reconnector.active).toBe(false);
        expect(session.inGame).toBe(true);
    });

    it('a drop in the lobby only restores the connection and the list (no SelectCharacter)', async () => {
        const { server, events } = await connectedSession({ inGame: false });
        server.socket.serverClose(1006);
        await advance(1000);
        expect(server.socket.sent.map((m) => m.type)).toEqual(['Auth', 'RequestCharacterList']);
        expect(events.at(-1)).toEqual(['recovered', { reentered: false }]);
    });

    it('keeps retrying with growing delays until the server is back', async () => {
        const { server, events } = await connectedSession();
        server.socket.serverClose(1006);
        server.refuse = true;
        await advance(1000); // attempt 1 fails
        expect(server.sockets).toHaveLength(2);
        await advance(1999);
        expect(server.sockets).toHaveLength(2); // attempt 2 waits 2 s
        await advance(1);
        expect(server.sockets).toHaveLength(3);
        server.refuse = false;
        await advance(3000); // attempt 3 after 3 s succeeds
        expect(server.sockets).toHaveLength(4);
        expect(events.filter((e) => Array.isArray(e) && e[0] === 'attempt').map((e) => e[1])).toEqual([1, 2, 3]);
        expect(events.at(-1)).toEqual(['recovered', { reentered: true }]);
    });

    it('gives up after 8 failed attempts (waits 1+2+...+8 s) and says so once', async () => {
        const { server, session, events } = await connectedSession();
        server.socket.serverClose(1006);
        server.refuse = true;
        await advance(35_000);
        expect(events.filter((e) => e === 'gaveUp')).toHaveLength(0);
        await advance(1000);
        expect(server.sockets).toHaveLength(1 + 8);
        expect(events.filter((e) => e === 'gaveUp')).toHaveLength(1);
        expect(events.filter((e) => Array.isArray(e) && e[0] === 'attempt')).toHaveLength(8);
        expect(session.reconnector.active).toBe(false);
        await advance(60_000); // nothing more happens
        expect(server.sockets).toHaveLength(9);
    });

    it('a rejected stored session also counts as a failed attempt', async () => {
        const { server, events } = await connectedSession();
        server.acceptSession = () => false;
        server.socket.serverClose(1006);
        await advance(1000);
        expect(events.some((e) => e === 'gaveUp')).toBe(false);
        expect(server.sockets).toHaveLength(2);
        expect(events.filter((e) => Array.isArray(e) && e[0] === 'attempt')).toHaveLength(2); // attempt 2 is waiting
    });

    it('does not reconnect after an intentional close, a first failed connect, or SessionReplaced', async () => {
        const { server, session, events } = await connectedSession();
        // SessionReplaced, then the server closes the socket
        server.socket.push({ type: 'SessionReplaced', payload: { reason: 'x' } });
        server.socket.serverClose(1008);
        await advance(20_000);
        expect(events).toEqual([]);
        expect(server.sockets).toHaveLength(1);

        // intentional
        const p = session.connect();
        await advance(0);
        await p;
        session.closeConnection();
        await advance(20_000);
        expect(events).toEqual([]);

        // first connect failing (never connected since closeConnection)
        server.refuse = true;
        const q = session.connect();
        await advance(0);
        await q;
        await advance(20_000);
        expect(events).toEqual([]);
    });

    it('SessionReplaced in the middle of a reconnect cancels it', async () => {
        const { server, session, events } = await connectedSession();
        server.socket.serverClose(1006);
        expect(session.reconnector.active).toBe(true);
        session.replaced = true;
        session.emit('sessionReplaced', 'other');
        await advance(0);
        expect(events).toEqual(['start', ['attempt', 1], 'cancelled']);
        expect(session.reconnector.active).toBe(false);
        await advance(20_000);
        expect(server.sockets).toHaveLength(1);
    });

    it('closeConnection (logout) during the wait cancels the reconnect', async () => {
        const { server, session, events } = await connectedSession();
        server.socket.serverClose(1006);
        session.closeConnection();
        await advance(20_000);
        expect(events).toEqual(['start', ['attempt', 1], 'cancelled']);
        expect(server.sockets).toHaveLength(1);
    });

    it('visibilitychange (visible) and online retry at once instead of waiting', async () => {
        const { server, events, envBits } = await connectedSession();
        server.socket.serverClose(1006);
        server.refuse = true;
        await advance(1000); // attempt 1 failed; attempt 2 would wait 2 s
        expect(server.sockets).toHaveLength(2);

        envBits.doc.visibilityState = 'hidden';
        envBits.listeners.visibilitychange(); // hidden: no effect
        await advance(0);
        expect(server.sockets).toHaveLength(2);

        server.refuse = false;
        envBits.doc.visibilityState = 'visible';
        envBits.listeners.visibilitychange();
        await advance(0);
        expect(server.sockets).toHaveLength(3);
        expect(events.at(-1)).toEqual(['recovered', { reentered: true }]);

        // online works the same way
        server.socket.serverClose(1006);
        server.refuse = true;
        await advance(1000);
        expect(server.sockets).toHaveLength(4); // attempt 1 of this drop failed; attempt 2 waits 2 s
        server.refuse = false;
        envBits.listeners.online();
        await advance(0);
        expect(server.sockets).toHaveLength(5);
    });

    it('a second close while reconnecting does not start a second loop', async () => {
        const { server, session, events } = await connectedSession();
        server.socket.serverClose(1006);
        session.emit('connectionClosed', false);
        session.emit('connectionClosed', false);
        expect(events.filter((e) => e === 'start')).toHaveLength(1);
    });

    it('Reconnector can be built on its own and disposed', () => {
        const { session } = makeSession();
        const r = new Reconnector({ session, env: fakeEnv().env });
        r.dispose();
        expect(r.active).toBe(false);
    });
});
