// The onboarding packets that fill models: crafting (CraftOpen), the journal (DiscoveryLog, AchievementLog and their one-shot notices),
// the level cap (ExpUpdate.maxLevel), item cooldowns (ItemUsed) and repeatable quests (QuestLog / NpcDialogue). The learned-skills and
// use-item flashes are in onboarding.test.js.
import { describe, it, expect } from 'vitest';
import { makeHarness } from './harness.js';

describe('crafting packets', () => {
    const RECIPE = {
        recipeId: 3, name: 'Iron Sword', resultTemplateId: 40, resultItemName: 'Iron Sword', minLevel: 2, meetsLevel: true, canCraft: true,
        ingredients: [{ templateId: 7, name: 'Iron Ingot', need: 2, have: 2 }],
    };

    it('CraftOpen fills the craft model and re-opens it on every push (after each craft)', () => {
        const h = makeHarness();
        const opened = [];
        h.state.craft.on('opened', () => opened.push(h.state.craft.recipes.map((r) => r.canCraft)));
        h.send('CraftOpen', { npcId: -9, npcName: 'Smith', recipes: [RECIPE] });
        h.send('CraftOpen', { npcId: -9, npcName: 'Smith', recipes: [{ ...RECIPE, canCraft: false }] });
        expect([h.state.craft.npcId, h.state.craft.npcName, h.state.craft.hasNpc()]).toEqual([-9, 'Smith', true]);
        expect(opened).toEqual([[true], [false]]);
        expect(h.state.shop.hasMerchant()).toBe(false); // a separate station
    });

    it('a new session and closeWindows close the crafting window', () => {
        const h = makeHarness();
        const closed = [];
        h.state.craft.on('closed', () => closed.push('closed'));
        h.send('CraftOpen', { npcId: -9, npcName: 'Smith', recipes: [RECIPE] });
        h.state.closeWindows();
        expect([closed, h.state.craft.hasNpc(), h.state.craft.recipes]).toEqual([['closed'], false, []]);
        h.send('CraftOpen', { npcId: -9, recipes: [RECIPE] });
        h.state.beginSession(2);
        expect(h.state.craft.hasNpc()).toBe(false);
    });

    it('is ignored while no character is in play', () => {
        const h = makeHarness({ begin: false });
        h.send('CraftOpen', { npcId: -9, recipes: [RECIPE] });
        expect(h.state.craft.hasNpc()).toBe(false);
    });
});

describe('journal packets', () => {
    it('DiscoveryLog and AchievementLog replace their lists as a whole', () => {
        const h = makeHarness();
        h.send('DiscoveryLog', { total: 2, discovered: 1, entries: [{ id: 'a', name: 'Well', xp: 25, discovered: true }, { id: 'b', name: 'Hill', xp: 10, discovered: false }] });
        h.send('AchievementLog', { entries: [{ id: 'x', name: 'First', description: 'd', unlocked: true, title: 'Pathfinder' }] });
        const d = h.state.discovery;
        expect([d.total, d.discovered, d.discoveries.map((e) => e.id), d.unlockedAchievements()]).toEqual([2, 1, ['a', 'b'], 1]);
        h.send('DiscoveryLog', { total: 2, discovered: 2, entries: [{ id: 'a', discovered: true }, { id: 'b', discovered: true }] });
        h.send('AchievementLog', { entries: [] });
        expect([d.discovered, d.discoveries.length, d.achievements]).toEqual([2, 2, []]);
    });

    it('DiscoveryUnlocked and AchievementUnlocked are one-shot notices; the logs that follow carry the state', () => {
        const h = makeHarness();
        const seen = [];
        h.state.discovery.on('discovery_unlocked', (e) => seen.push(['discovery', e]));
        h.state.discovery.on('achievement_unlocked', (e) => seen.push(['achievement', e]));
        h.send('DiscoveryUnlocked', { id: 'b', name: 'Hill', xp: 10 });
        h.send('AchievementUnlocked', { id: 'x', name: 'First', title: null });
        expect(seen).toEqual([['discovery', { id: 'b', name: 'Hill', xp: 10 }], ['achievement', { id: 'x', name: 'First', title: null }]]);
        expect(h.state.discovery.discoveries).toEqual([]);
    });

    it('a new session wipes the journal', () => {
        const h = makeHarness();
        h.send('DiscoveryLog', { total: 1, discovered: 1, entries: [{ id: 'a', discovered: true }] });
        h.send('AchievementLog', { entries: [{ id: 'x', unlocked: true }] });
        h.state.beginSession(2);
        const d = h.state.discovery;
        expect([d.discoveries, d.total, d.discovered, d.achievements]).toEqual([[], 0, 0, []]);
    });
});

describe('level cap', () => {
    it('ExpUpdate carries maxLevel into the player (0 / absent = no cap)', () => {
        const h = makeHarness();
        const me = h.state.selfPlayer;
        h.send('ExpUpdate', { level: 4, exp: 10, expToNext: 100 });
        expect([me.maxLevel, me.isMaxLevel()]).toEqual([0, false]);
        h.send('ExpUpdate', { level: 9, exp: 10, expToNext: 100, maxLevel: 10 });
        expect([me.level, me.maxLevel, me.isMaxLevel()]).toEqual([9, 10, false]);
        h.send('ExpUpdate', { level: 10, exp: 0, expToNext: 0, maxLevel: 10 });
        expect(me.isMaxLevel()).toBe(true);
        h.send('ExpUpdate', { level: 10, exp: 0, expToNext: 0 }); // a packet without it keeps the cap
        expect(me.maxLevel).toBe(10);
    });
});

describe('item cooldowns', () => {
    it('ItemUsed starts the group countdown on the server clock; Inventory resends and rejections leave it alone', () => {
        const h = makeHarness({ nowMs: 500_000 });
        const item = { objectId: 11, name: 'Health Potion', use: { healHp: 50, cooldownMs: 15000, cooldownGroup: 'potion' } };
        const used = [];
        h.state.inventory.on('item_used', (n) => used.push(n));
        h.send('Inventory', { items: [item], stats: {} });
        expect(h.state.inventory.cooldownRemainingMs(item, h.clock.now())).toBe(0);
        h.send('ItemUsed', { objectId: 11, templateId: 5, name: 'Health Potion', cooldownMs: 15000, cooldownGroup: 'potion', healed: 50 });
        expect(used).toEqual(['Health Potion']);
        h.clock.t += 4000;
        expect(h.state.inventory.cooldownRemainingMs(item, h.clock.now())).toBe(11000);
        h.send('Inventory', { items: [item], stats: {} });
        h.send('ItemUseRejected', { objectId: 11, reason: 'cooldown' });
        expect(h.state.inventory.cooldownRemainingMs(item, h.clock.now())).toBe(11000);
        h.clock.t += 11000;
        expect(h.state.inventory.cooldownRemainingMs(item, h.clock.now())).toBe(0);
    });

    it('an ItemUsed without a group or cooldown (an older server) starts no countdown; a new session forgets them', () => {
        const h = makeHarness();
        h.send('ItemUsed', { objectId: 11, name: 'Apple' });
        expect(h.state.inventory.itemCooldowns.size).toBe(0);
        h.send('ItemUsed', { objectId: 11, name: 'Apple', cooldownMs: 5000, cooldownGroup: 'food' });
        expect(h.state.inventory.itemCooldowns.size).toBe(1);
        h.state.beginSession(2);
        expect(h.state.inventory.itemCooldowns.size).toBe(0);
    });
});

describe('repeatable quests', () => {
    it('QuestLog and NpcDialogue entries keep repeatable / timesCompleted; the tracker lists only the Active ones', () => {
        const h = makeHarness();
        h.send('QuestLog', { quests: [
            { questId: 1, name: 'Wolf Bounty', state: 'Completed', repeatable: true, timesCompleted: 3, objectiveKind: 'Kill', progress: 5, target: 5 },
            { questId: 2, name: 'Rat Bounty', state: 'Active', repeatable: true, timesCompleted: 0, objectiveKind: 'Kill', progress: 1, target: 5 },
            { questId: 3, name: 'Old Quest', state: 'Active', objectiveKind: 'Kill', progress: 0, target: 1 },
        ] });
        expect(h.state.quest.log.map((q) => [q.repeatable ?? false, q.timesCompleted ?? 0])).toEqual([[true, 3], [true, 0], [false, 0]]);
        expect(h.state.quest.activeQuests().map((q) => q.questId)).toEqual([2, 3]);
        h.send('NpcDialogue', {
            npcId: -4, npcName: 'Board', isMerchant: false,
            offerable: [{ questId: 8, name: 'Bounty', repeatable: true }], active: [{ questId: 2, name: 'Rat Bounty', repeatable: true }],
        });
        expect(h.state.quest.offerable[0].repeatable).toBe(true);
        expect(h.state.quest.active[0].repeatable).toBe(true);
    });
});
