import { describe, it, expect } from 'vitest';
import { makeHarness } from './harness.js';

// The burst the server sends after `Spawned` (WebSocketHandler.cs): nearby spawns, own PlayerSpawn, then
// Inventory, GoldUpdate, ManaUpdate, ExpUpdate, QuestLog, SkillCatalog, LearnedSkills, BuffCatalog, DiscoveryLog, AchievementLog, AutoBattleStatus.
describe('Spawned burst', () => {
    it('fills every model, in the server order', () => {
        const h = makeHarness({ selfId: 7 });
        h.state.currentMapId = 'starter_village';
        const burst = [
            ['NpcSpawn', { objectId: -1, templateId: 3, name: 'Guard', hp: 100, maxHp: 100, level: 5, kind: 'Guard', canAggro: false,
                description: null, imageLink: '/art-cache/g.png', blobLink: null, ringLink: null, size: 80, isMoving: false,
                pos: { x: 100, y: 100, z: 0 }, questIndicator: 'GoldExclamation' }],
            ['NpcSpawn', { objectId: -2, templateId: 4, name: 'Wolf', hp: 30, maxHp: 30, level: 2, kind: 'Monster', canAggro: true,
                size: 72, isMoving: true, start: { x: 0, y: 0, z: 0 }, dest: { x: 50, y: 0, z: 0 }, startTime: 1000, arrivalTime: 2000 }],
            ['LootSpawn', { objectId: 20, templateId: 14, name: 'Log', stackable: true, count: 2, pos: { x: 5, y: 5, z: 0 } }],
            ['ResourceNodeSpawn', { objectId: 30, templateId: 1, name: 'Oak', available: true, pos: { x: 9, y: 9, z: 0 }, imageLink: null, size: 100 }],
            ['PlayerSpawn', { objectId: 8, name: 'Bob', hp: 10, maxHp: 10, level: 1, isFlagged: false, isPk: false, flagExpiresAt: 0,
                isMoving: false, pos: { x: 1, y: 1, z: 0 } }],
            ['PlayerSpawn', { objectId: 7, name: 'Me', hp: 90, maxHp: 100, level: 5, isFlagged: false, isPk: false, flagExpiresAt: 0,
                isMoving: false, pos: { x: 300, y: 400, z: 0 } }],
            ['Inventory', { items: [{ objectId: 1, templateId: 5, name: 'Sword', slot: 'Weapon', equipSlot: 'Weapon', count: 1 }], stats: { attackDamage: 5 } }],
            ['GoldUpdate', { gold: 12 }],
            ['ManaUpdate', { mp: 40, maxMp: 50 }],
            ['ExpUpdate', { level: 5, exp: 120, expToNext: 500, maxLevel: 10 }],
            ['QuestLog', { quests: [{ questId: 1, name: 'Wolves', state: 'Active', objectiveKind: 'Kill', progress: 1, target: 3 }] }],
            ['SkillCatalog', [{ templateId: 2, skillId: 'fireball', name: 'Fireball', class: 'Magic', cooldownMs: 5000 }]],
            ['LearnedSkills', { skills: [2] }],
            ['BuffCatalog', [{ buffId: 'rage', name: 'Rage', tooltipLines: null }]],
            ['DiscoveryLog', { total: 2, discovered: 1, entries: [{ id: 'a', name: 'Old Well', xp: 25, discovered: true }, { id: 'b', name: 'Hill', xp: 10, discovered: false }] }],
            ['AchievementLog', { entries: [{ id: 'x', name: 'First Steps', description: 'Leave the village', unlocked: true, title: 'Pathfinder' }] }],
            ['AutoBattleStatus', { enabled: false, status: 'stopped', reason: '' }],
        ];
        for (const [type, payload] of burst) h.send(type, payload);

        const s = h.state;
        expect(s.selfPlayer.pos).toEqual({ x: 300, y: 400 });
        expect([s.selfPlayer.gold, s.selfPlayer.mp, s.selfPlayer.maxMp, s.selfPlayer.exp]).toEqual([12, 40, 50, 120]);
        expect([...s.world.npcs.keys()]).toEqual([-1, -2]);
        expect(s.world.npcs.get(-1).questIndicator).toBe('GoldExclamation');
        expect(s.world.npcs.get(-2).isMoving).toBe(true);
        expect(s.world.npcs.get(-2).positionAt(1500)).toEqual({ x: 25, y: 0 });
        expect(s.world.groundItems.size).toBe(1);
        expect(s.world.resourceNodes.get(30).size).toBe(100);
        expect([...s.world.otherPlayers.keys()]).toEqual([8]);
        expect(s.inventory.equippedInSlot('Weapon').name).toBe('Sword');
        expect(s.quest.activeQuests().length).toBe(1);
        expect(s.hotbar.isManualSkill(2)).toBe(true);
        expect(s.buffCatalog.getEntry('rage').name).toBe('Rage');
        expect([s.selfPlayer.maxLevel, s.selfPlayer.isMaxLevel()]).toEqual([10, false]);
        expect(s.hotbar.hasLearnedList()).toBe(true);
        expect(s.hotbar.learned).toEqual([2]);
        expect([s.discovery.total, s.discovery.discovered, s.discovery.discoveries.map((e) => e.id)]).toEqual([2, 1, ['a', 'b']]);
        expect([s.discovery.achievements.length, s.discovery.unlockedAchievements()]).toEqual([1, 1]);
        expect([s.craft.hasNpc(), s.shop.hasMerchant()]).toEqual([false, false]); // stations stay closed until an NPC is opened
        expect(h.events.at(-1)[0]).toBe('auto_battle_status');
    });
});
