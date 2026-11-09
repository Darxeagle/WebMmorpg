// The onboarding models: the station base (shop + craft), the journal (discovery log + achievements), the level cap and the item cooldowns.
import { describe, it, expect } from 'vitest';
import { StationModel } from '../../src/model/stationModel.js';
import { ShopModel } from '../../src/model/shopModel.js';
import { CraftModel } from '../../src/model/craftModel.js';
import { DiscoveryModel } from '../../src/model/discoveryModel.js';
import { InventoryModel } from '../../src/model/inventoryModel.js';
import { PlayerModel } from '../../src/model/playerModel.js';
import { GameState } from '../../src/model/gameState.js';

const RECIPE = {
    recipeId: 3, name: 'Iron Sword', resultTemplateId: 40, resultItemName: 'Iron Sword', minLevel: 2, meetsLevel: true, canCraft: false,
    ingredients: [{ templateId: 7, name: 'Iron Ingot', need: 2, have: 1 }],
};

describe('station model', () => {
    it('opens and closes with the NPC, names its hint condition and event after its kind', () => {
        const st = new StationModel('bank', 'bankerId');
        const events = [];
        st.on('opened', () => events.push('opened'));
        st.on('closed', () => events.push('closed'));
        expect(st.hasNpc()).toBe(false);
        st.setData({ bankerId: -1, npcName: 'Teller' });
        expect([st.hasNpc(), st.npcId, st.npcName]).toEqual([true, -1, 'Teller']); // -1 is a real NPC id
        expect([st.openCondition(), st.closedEvent()]).toEqual(['bank_open', 'bank_closed']);
        st.clear();
        expect([st.hasNpc(), st.npcId, st.npcName, events]).toEqual([false, null, '', ['opened', 'closed']]);
    });

    it('shop keeps its merchant API on top of the station', () => {
        const shop = new ShopModel();
        expect(shop).toBeInstanceOf(StationModel);
        expect(shop.kind).toBe('shop');
        shop.setData({ merchantId: -3, npcName: 'Gus', npcDescription: 'Bread', gold: 12.9, items: [{ templateId: 1 }] });
        expect([shop.merchantId, shop.hasMerchant(), shop.npcId, shop.npcName, shop.npcDescription, shop.gold]).toEqual([-3, true, -3, 'Gus', 'Bread', 12]);
        shop.clear();
        expect([shop.merchantId, shop.hasMerchant(), shop.gold, shop.items, shop.npcDescription]).toEqual([null, false, 0, [], '']);
    });

    it('craft reads npcId / npcName / recipes, re-opens on every push and clears', () => {
        const craft = new CraftModel();
        expect(craft.kind).toBe('craft');
        const events = [];
        craft.on('opened', () => events.push('opened'));
        craft.on('closed', () => events.push('closed'));
        craft.setData({ npcId: -9, npcName: 'Smith', recipes: [RECIPE] });
        craft.setData({ npcId: -9, npcName: 'Smith', recipes: [{ ...RECIPE, canCraft: true }] });
        expect([craft.npcId, craft.npcName, craft.recipes.length, craft.recipes[0].canCraft]).toEqual([-9, 'Smith', 1, true]);
        craft.setData({ npcId: -9, recipes: null }); // malformed recipes read as none
        expect(craft.recipes).toEqual([]);
        craft.clear();
        expect([craft.hasNpc(), craft.recipes, events]).toEqual([false, [], ['opened', 'opened', 'opened', 'closed']]);
    });

    it('a game state wipes every station on beginSession and closeWindows', () => {
        const s = new GameState();
        expect(s.stations()).toEqual([s.shop, s.craft]);
        s.beginSession(1);
        s.shop.setData({ merchantId: -2, npcName: 'Gus' });
        s.craft.setData({ npcId: -3, npcName: 'Smith', recipes: [RECIPE] });
        const closed = [];
        s.shop.on('closed', () => closed.push('shop'));
        s.craft.on('closed', () => closed.push('craft'));
        s.closeWindows();
        expect(closed).toEqual(['shop', 'craft']);
        s.craft.setData({ npcId: -3, recipes: [RECIPE] });
        s.discovery.setAchievementLog({ entries: [{ id: 'a', unlocked: true }] });
        s.beginSession(2);
        expect([s.craft.hasNpc(), s.craft.recipes, s.discovery.achievements]).toEqual([false, [], []]);
    });
});

describe('discovery model', () => {
    const LOG = {
        total: 3, discovered: 1,
        entries: [{ id: 'a', name: 'Old Well', xp: 25, discovered: true }, { id: 'b', name: 'Hill', xp: 10, discovered: false }, null, 'junk', { id: 'c', name: 'Cave', xp: 5 }],
    };

    it('a discovery log replaces the list (skips malformed entries) and keeps the server counts', () => {
        const d = new DiscoveryModel();
        let changes = 0;
        d.on('changed', () => changes++);
        d.setDiscoveryLog(LOG);
        expect(d.discoveries.map((e) => e.id)).toEqual(['a', 'b', 'c']);
        expect([d.total, d.discovered, changes]).toEqual([3, 1, 1]);
        d.setDiscoveryLog({ entries: [{ id: 'z', discovered: true }] }); // replace, not merge; counts fall back to the entries
        expect(d.discoveries.map((e) => e.id)).toEqual(['z']);
        expect([d.total, d.discovered, changes]).toEqual([1, 1, 2]);
        d.setDiscoveryLog({}); // no entries at all
        expect([d.discoveries, d.total, d.discovered]).toEqual([[], 0, 0]);
    });

    it('an achievement log replaces the list and counts the unlocked ones', () => {
        const d = new DiscoveryModel();
        d.setAchievementLog({ entries: [{ id: 'x', name: 'First', unlocked: true, title: 'Pathfinder' }, { id: 'y', name: 'Second', unlocked: false }] });
        expect([d.achievements.length, d.unlockedAchievements()]).toEqual([2, 1]);
        d.setAchievementLog({ entries: [{ id: 'y', unlocked: true }] });
        expect(d.achievements.map((e) => e.id)).toEqual(['y']);
        d.setAchievementLog(undefined);
        expect(d.achievements).toEqual([]);
    });

    it('the one-shot notices only announce; they change nothing', () => {
        const d = new DiscoveryModel();
        d.setDiscoveryLog(LOG);
        const seen = [];
        d.on('discovery_unlocked', (e) => seen.push(['d', e]));
        d.on('achievement_unlocked', (e) => seen.push(['a', e]));
        d.on('changed', () => seen.push('changed'));
        d.noteDiscovery({ id: 'b', name: 'Hill', xp: 10 });
        d.noteAchievement({ id: 'x', name: 'First', title: 'Pathfinder' });
        expect(seen).toEqual([['d', { id: 'b', name: 'Hill', xp: 10 }], ['a', { id: 'x', name: 'First', title: 'Pathfinder' }]]);
        expect(d.discovered).toBe(1);
    });

    it('clear empties everything', () => {
        const d = new DiscoveryModel();
        d.setDiscoveryLog(LOG);
        d.setAchievementLog({ entries: [{ id: 'x' }] });
        d.clear();
        expect([d.discoveries, d.total, d.discovered, d.achievements]).toEqual([[], 0, 0, []]);
    });
});

describe('player model: level cap', () => {
    it('maxLevel 0 means no cap; the cap is kept when a packet omits it', () => {
        const p = new PlayerModel(1);
        expect([p.maxLevel, p.isMaxLevel()]).toEqual([0, false]);
        p.setExperience(5, 10, 100); // an older server
        expect([p.maxLevel, p.isMaxLevel()]).toEqual([0, false]);
        p.setExperience(9, 10, 100, 10);
        expect([p.maxLevel, p.isMaxLevel()]).toEqual([10, false]);
        p.setExperience(10, 0, 0, 10);
        expect(p.isMaxLevel()).toBe(true);
        p.setExperience(10, 0, 0); // the cap sticks
        expect([p.maxLevel, p.isMaxLevel()]).toEqual([10, true]);
        p.setExperience(10, 0, 0, 0); // an explicit 0 = no cap
        expect(p.isMaxLevel()).toBe(false);
    });
});

describe('inventory model: item cooldowns and quick use', () => {
    const POTION = { objectId: 11, name: 'Health Potion', use: { healHp: 50, cooldownMs: 15000, cooldownGroup: 'potion' } };
    const POTION2 = { objectId: 12, name: 'Big Potion', use: { healHp: 90, cooldownMs: 15000, cooldownGroup: 'potion' } };
    const BREAD = { objectId: 13, name: 'Bread', use: { healHp: 5, cooldownMs: 5000, cooldownGroup: 'food' } };
    const LOG = { objectId: 14, name: 'Log', use: null };

    it('noteUsed starts the group countdown and announces the item; the Inventory resend does not reset it', () => {
        const inv = new InventoryModel();
        const used = [];
        let changes = 0;
        inv.on('item_used', (n) => used.push(n));
        inv.on('changed', () => changes++);
        inv.noteUsed('Health Potion', 'potion', 15000, 100_000);
        expect([used, changes]).toEqual([['Health Potion'], 0]); // 'changed' stays quiet
        expect(inv.cooldownRemainingMs(POTION, 100_000)).toBe(15000);
        expect(inv.cooldownRemainingMs(POTION2, 107_000)).toBe(8000); // same group
        expect(inv.cooldownRemainingMs(BREAD, 107_000)).toBe(0); // other group
        expect(inv.cooldownRemainingMs(LOG, 107_000)).toBe(0); // no use / no group
        expect(inv.cooldownRemainingMs(POTION, 115_000)).toBe(0); // ready again
        inv.setAll([POTION], {});
        expect(inv.cooldownRemainingMs(POTION, 101_000)).toBe(14000);
        inv.clear();
        expect(inv.cooldownRemainingMs(POTION, 101_000)).toBe(0);
    });

    it('an item without a group or a cooldown starts nothing', () => {
        const inv = new InventoryModel();
        inv.noteUsed('Apple', '', 5000, 1);
        inv.noteUsed('Apple', 'food', 0, 1);
        expect(inv.itemCooldowns.size).toBe(0);
    });

    it('usableItems lists the bag stacks that can be used; quickUseItem prefers one that is ready', () => {
        const inv = new InventoryModel();
        inv.setAll([LOG, POTION, { ...BREAD, slot: 'Armor' }, POTION2, BREAD], {});
        expect(inv.usableItems().map((i) => i.objectId)).toEqual([11, 12, 13]);
        expect(inv.quickUseItem(0).objectId).toBe(11);
        inv.noteUsed('Health Potion', 'potion', 15000, 1000);
        expect(inv.quickUseItem(2000).objectId).toBe(13); // both potions cool down: the bread is next
        inv.noteUsed('Bread', 'food', 5000, 2000);
        expect(inv.quickUseItem(3000).objectId).toBe(11); // everything cools down: the first usable one (the server then says "cooldown")
        inv.setAll([LOG], {});
        expect(inv.quickUseItem(3000)).toBe(null);
    });
});
