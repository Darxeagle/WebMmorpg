// Shared test harness for the packet handlers: a tiny fake router, a fake clock, recording fake commands.
import { GameState } from '../../src/model/gameState.js';
import { registerAllHandlers } from '../../src/app/handlers/index.js';

export function makeRouter() {
    const routes = new Map();
    return {
        routes,
        on(type, fn) {
            if (!routes.has(type)) routes.set(type, []);
            routes.get(type).push(fn);
        },
        /** Dispatches `{type, payload?}`; returns whether any handler ran (unknown types are ignored). */
        dispatch(msg) {
            const fns = routes.get(msg.type);
            if (!fns) return false;
            for (const fn of fns) fn(msg.payload, msg);
            return true;
        },
    };
}

export function makeHarness({ selfId = 1, begin = true, nowMs = 1_000_000 } = {}) {
    const clock = { t: nowMs, now() { return this.t; } };
    const calls = [];
    const commands = new Proxy({}, {
        get: (_t, name) => (...args) => { calls.push([String(name), ...args]); return true; },
    });
    const state = new GameState();
    const router = makeRouter();
    registerAllHandlers(router, state, { clock, commands });
    if (begin) state.beginSession(selfId);
    const events = [];
    for (const name of ['combat_hit', 'own_cast_started', 'own_cast_interrupted', 'map_change_requested',
        'auto_battle_status', 'session_replaced']) {
        state.on(name, (...args) => events.push([name, ...args]));
    }
    /** Sends a packet the way the router hands it over: a JSON round trip (no undefined, no class instances). */
    const send = (type, payload) => {
        const msg = payload === undefined ? { type } : { type, payload };
        return router.dispatch(JSON.parse(JSON.stringify(msg)));
    };
    const spawnNpc = (id, kind = 'Monster', pos = { x: 100, y: 100, z: 0 }) =>
        send('NpcSpawn', { objectId: id, name: `Mob${id}`, hp: 50, maxHp: 50, kind, level: 2, pos });
    return { state, router, clock, commands, calls, events, send, spawnNpc };
}
