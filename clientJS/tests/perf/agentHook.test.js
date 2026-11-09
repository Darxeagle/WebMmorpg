import { describe, it, expect } from 'vitest';
import { plain, installAgentHook } from '../../src/perf/agentHook.js';
import { GameState } from '../../src/model/gameState.js';

describe('plain', () => {
    it('turns Maps and Sets into JSON-safe values and drops private fields and functions', () => {
        const v = plain({ a: new Map([[1, { x: 1 }]]), s: new Set([1, 2]), _hidden: 1, f() {}, n: NaN, u: undefined });
        expect(v).toEqual({ a: { 1: { x: 1 } }, s: [1, 2], n: null, u: null });
    });

    it('caps depth and list length', () => {
        const deep = { a: { b: { c: { d: { e: { f: 1 } } } } } };
        expect(JSON.stringify(plain(deep))).toContain('[deep]');
        expect(plain(Array.from({ length: 500 }, (_, i) => i)).length).toBe(60);
    });
});

describe('installAgentHook', () => {
    it('reports mode "none" and an empty snapshot before the app exists', () => {
        const win = {};
        const hook = installAgentHook(win);
        expect(win.__game).toBe(hook);
        expect(hook.mode()).toBe('none');
        expect(hook.state()).toEqual({ mode: 'none', mapId: '' });
        expect(hook.gui()).toEqual([]);
        expect(hook.entities()).toEqual([]);
        expect(hook.find('x')).toEqual([]);
    });

    it('exposes the onboarding slices (craft, discovery, achievements, item cooldowns, level cap) in state()', () => {
        const state = new GameState();
        state.beginSession(1);
        const clock = { now: () => 10_000 };
        const win = { __app: { mode: 'game', session: { clock }, game: { state } } };
        const hook = installAgentHook(win);
        let s = hook.state();
        expect(s.craft).toBe(null);
        expect(s.discovery).toEqual({ total: 0, discovered: 0, entries: [] });
        expect(s.achievements).toEqual([]);
        expect(s.itemCooldowns).toEqual([]);
        state.craft.setData({ npcId: -9, npcName: 'Smith', recipes: [{ recipeId: 3, name: 'Sword' }] });
        state.discovery.setDiscoveryLog({ total: 1, discovered: 0, entries: [{ id: 'a', name: 'Well', xp: 25, discovered: false }] });
        state.discovery.setAchievementLog({ entries: [{ id: 'x', name: 'First', unlocked: false }] });
        state.inventory.noteUsed('Health Potion', 'potion', 15000, 4000);
        state.selfPlayer.setExperience(10, 0, 0, 10);
        s = hook.state();
        expect(s.craft).toEqual({ npcId: -9, npcName: 'Smith', recipes: [{ recipeId: 3, name: 'Sword' }] });
        expect(s.discovery.entries.map((e) => e.id)).toEqual(['a']);
        expect(s.achievements.map((e) => e.id)).toEqual(['x']);
        expect(s.itemCooldowns).toEqual([{ group: 'potion', ms: 15000, remainingMs: 9000 }]);
        expect(s.self.maxLevel).toBe(10);
    });

    it('logs packets in both directions without Ping / Pong and merges registered slices into state()', () => {
        const sent = [];
        const net = { send: (o) => { sent.push(o); return true; } };
        const router = { dispatch: () => true };
        const win = { __app: { mode: 'game', session: { net, router }, game: { state: { currentMapId: 'm', selfPlayer: null } } } };
        const hook = installAgentHook(win);
        net.send({ type: 'Ping' });
        net.send({ type: 'MoveRequest', payload: { dest: { x: 1, y: 2 } } });
        router.dispatch({ type: 'MoveStart', payload: { objectId: 1 } });
        router.dispatch({ type: 'Pong' });
        expect(sent.length).toBe(2);
        expect(hook.net().map((p) => `${p.dir} ${p.type}`)).toEqual(['-> MoveRequest', '<- MoveStart']);
        expect(hook.state()).toEqual({ mode: 'game', mapId: 'm' });
    });

    it('never puts the session token of an Auth packet into the packet log', () => {
        const net = { send: () => true };
        const win = { __app: { mode: 'game', session: { net, router: { dispatch: () => true } }, game: { state: { currentMapId: '', selfPlayer: null } } } };
        const hook = installAgentHook(win);
        net.send({ type: 'Auth', payload: { accessToken: 'SECRET' } });
        expect(JSON.stringify(hook.net())).not.toContain('SECRET');
    });
});
