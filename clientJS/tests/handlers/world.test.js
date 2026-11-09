import { describe, it, expect } from 'vitest';
import { makeHarness } from './harness.js';

describe('world handlers', () => {
    it('PlayerSpawn updates self', () => {
        const { state, send } = makeHarness();
        send('PlayerSpawn', { objectId: 1, name: 'Me', hp: 90, maxHp: 100, level: 5, isMoving: false, pos: { x: 10, y: 20, z: 0 } });
        expect([state.selfPlayer.name, state.selfPlayer.level, state.selfPlayer.pos]).toEqual(['Me', 5, { x: 10, y: 20 }]);
        expect(state.world.otherPlayers.size).toBe(0);
    });

    it('PlayerSpawn creates other players keyed by number, PlayerDespawn removes them', () => {
        const { state, send } = makeHarness();
        send('PlayerSpawn', { objectId: 42, name: 'Bob', hp: 10, maxHp: 10, level: 1, isMoving: false, pos: { x: 1, y: 2, z: 0 } });
        expect(state.world.otherPlayers.get(42).name).toBe('Bob');
        send('PlayerDespawn', { objectId: 42 });
        expect(state.world.otherPlayers.has(42)).toBe(false);
    });

    it('MoveStart / MoveStop for an unseen player creates it', () => {
        const { state, send } = makeHarness();
        send('MoveStart', { objectId: 77, start: { x: 0, y: 0, z: 0 }, dest: { x: 100, y: 0, z: 0 }, startTime: 1000, arrivalTime: 2000 });
        const p = state.world.otherPlayers.get(77);
        expect(p.isMoving).toBe(true);
        expect(p.positionAt(1500)).toEqual({ x: 50, y: 0 });
        send('MoveStop', { objectId: 77, pos: { x: 100, y: 0, z: 0 } });
        expect(p.isMoving).toBe(false);
        expect(p.pos).toEqual({ x: 100, y: 0 });
    });

    it('move events for an unknown NPC are ignored', () => {
        const { state, send } = makeHarness();
        send('MoveStart', { objectId: -99, start: { x: 0, y: 0 }, dest: { x: 1, y: 1 }, startTime: 0, arrivalTime: 1 });
        send('MoveStop', { objectId: -99, pos: { x: 0, y: 0 } });
        expect(state.world.npcs.size).toBe(0);
    });

    it('a self MoveStart (click or stick leg) keeps finalDest and tolerates a zero-length leg', () => {
        const { state, send } = makeHarness();
        send('MoveStart', { objectId: 1, start: { x: 0, y: 0 }, dest: { x: 10, y: 0 }, finalDest: { x: 99, y: 5 }, startTime: 0, arrivalTime: 100 });
        expect(state.selfPlayer.moveFinalDest).toEqual({ x: 99, y: 5 });
        send('MoveStart', { objectId: 1, start: { x: 7, y: 7 }, dest: { x: 7, y: 7 }, startTime: 500, arrivalTime: 500 });
        expect(state.selfPlayer.positionAt(500)).toEqual({ x: 7, y: 7 });
    });

    it('an NPC mover is found by its negative id', () => {
        const h = makeHarness();
        h.spawnNpc(-1);
        h.send('MoveStart', { objectId: -1, start: { x: 0, y: 0 }, dest: { x: 10, y: 0 }, startTime: 0, arrivalTime: 10 });
        expect(h.state.world.npcs.get(-1).isMoving).toBe(true);
    });

    it('a killed monster stays as a corpse (hp 0) until its NpcDespawn arrives, and loses the selection at once', () => {
        const h = makeHarness();
        h.spawnNpc(-4);
        h.state.targeting.setTarget(-4, false, false);
        h.send('CombatHit', { attackerId: 1, targetId: -4, damage: 50, targetHp: 0, targetMaxHp: 50, isDead: true });
        const npc = h.state.world.npcs.get(-4);
        expect(npc).toBeTruthy(); // the body is still in the world
        expect(npc.isCorpse).toBe(true);
        expect(h.state.targeting.hasTarget()).toBe(false);
        h.send('NpcDespawn', { objectId: -4 }); // ~10 s later
        expect(h.state.world.npcs.has(-4)).toBe(false);
    });

    it('an NpcSpawn with hp 0 (a body that came into view later) is a corpse; a knockback still slides it', () => {
        const h = makeHarness();
        h.send('NpcSpawn', { objectId: -5, name: 'Rat', hp: 0, maxHp: 50, kind: 'Monster', level: 1, pos: { x: 10, y: 10, z: 0 } });
        const npc = h.state.world.npcs.get(-5);
        expect(npc.isCorpse).toBe(true);
        h.send('MoveStart', { objectId: -5, start: { x: 10, y: 10 }, dest: { x: 110, y: 10 }, startTime: 0, arrivalTime: 100 });
        expect(npc.positionAt(50)).toEqual({ x: 60, y: 10 });
    });

    it('NpcSpawn then NpcDespawn of the selected NPC drops the selection and tells the server', () => {
        const h = makeHarness();
        h.spawnNpc(-3);
        expect(h.state.world.npcs.has(-3)).toBe(true);
        h.state.targeting.setTarget(-3, false, false);
        h.send('NpcDespawn', { objectId: -3 });
        expect(h.state.world.npcs.has(-3)).toBe(false);
        expect(h.state.targeting.hasTarget()).toBe(false);
        expect(h.calls.map((c) => c[0])).toEqual(['attackStop', 'gatherStop']);
    });

    it('despawning something that is not selected sends nothing', () => {
        const h = makeHarness();
        h.spawnNpc(-3);
        h.send('NpcDespawn', { objectId: -3 });
        expect(h.calls).toEqual([]);
    });

    it('PlayerDespawn of the selected player drops the selection', () => {
        const h = makeHarness();
        h.send('PlayerSpawn', { objectId: 42, name: 'Bob', pos: { x: 0, y: 0 } });
        h.state.targeting.setTarget(42, true, false);
        h.send('PlayerDespawn', { objectId: 42 });
        expect(h.state.targeting.hasTarget()).toBe(false);
    });

    it('NpcQuestIndicator sets and clears the icon', () => {
        const h = makeHarness();
        h.spawnNpc(-3, 'Civilian');
        h.send('NpcQuestIndicator', { npcId: -3, indicator: 'GoldQuestion' });
        expect(h.state.world.npcs.get(-3).questIndicator).toBe('GoldQuestion');
        h.send('NpcQuestIndicator', { npcId: -3, indicator: null });
        expect(h.state.world.npcs.get(-3).questIndicator).toBe('');
        h.send('NpcQuestIndicator', { npcId: -77, indicator: 'GoldQuestion' }); // unknown NPC: no crash
    });

    it('loot and resource nodes', () => {
        const { state, send } = makeHarness();
        send('LootSpawn', { objectId: 8, templateId: 14, name: 'Log', icon: 'wood_log', stackable: true, count: 2, pos: { x: 5, y: 5 } });
        expect(state.world.groundItems.get(8).count).toBe(2);
        expect(state.world.groundItems.get(8).icon).toBe('wood_log'); // the icon key the loot token's picture is loaded by
        send('LootDespawn', { objectId: 8 });
        expect(state.world.groundItems.has(8)).toBe(false);

        send('ResourceNodeSpawn', { objectId: 6, templateId: 1, name: 'Oak', available: true, pos: { x: 1, y: 1 } });
        send('ResourceNodeUpdate', { objectId: 6, available: false });
        expect(state.world.resourceNodes.get(6).available).toBe(false);
        send('ResourceNodeUpdate', { objectId: 99, available: false }); // unknown: no crash
        send('ResourceNodeDespawn', { objectId: 6 });
        expect(state.world.resourceNodes.size).toBe(0);
    });

    it('MapChanged keeps entities but drops projectiles and the target', () => {
        const h = makeHarness();
        h.spawnNpc(-3);
        h.state.targeting.setTarget(-3, false, false);
        h.send('ProjectileLaunch', { projectileId: 3, attackerId: 1, targetId: -3, origin: { x: 0, y: 0 }, launchTime: 0, speed: 100 });

        h.send('MapChanged', { mapId: 'other_map', pos: { x: 50, y: 60 } });
        expect(h.state.world.npcs.has(-3)).toBe(true);
        expect(h.state.world.projectiles.size).toBe(0);
        expect(h.state.targeting.hasTarget()).toBe(false);
        expect(h.state.currentMapId).toBe('other_map');
        expect(h.state.selfPlayer.pos).toEqual({ x: 50, y: 60 });
        expect(h.events).toEqual([['map_change_requested', 'other_map']]);
    });

    it('game packets are dropped while no character is in play', () => {
        const h = makeHarness({ begin: false });
        expect(h.state.isInGame()).toBe(false);
        h.send('PlayerSpawn', { objectId: 1, name: 'X', pos: { x: 1, y: 1 } });
        h.send('NpcSpawn', { objectId: -1, name: 'N', hp: 1, maxHp: 1, pos: { x: 1, y: 1 } });
        h.send('Inventory', { items: [], stats: {} });
        h.send('CastStarted', { casterId: 1, skillId: 1 });
        expect(h.state.world.npcs.size).toBe(0);
    });

    it('unknown packet types are not handled (the router reports false)', () => {
        const { send } = makeHarness();
        for (const type of ['ItemInspected', 'FixtureSpawn', 'MachineryToggle', 'TrackSignDiscovered', 'AttackSwingStart', 'CombatStop', 'Whatever']) {
            expect(send(type, {})).toBe(false);
        }
    });
});
