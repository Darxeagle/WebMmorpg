import { describe, it, expect } from 'vitest';
import { makeHarness } from './harness.js';

describe('player handlers', () => {
    it('account packets', () => {
        const h = makeHarness();
        h.send('Inventory', { items: [{ objectId: 1, name: 'Log' }], stats: { armor: 3 } });
        expect(h.state.inventory.items.length).toBe(1);
        expect(h.state.inventory.stats.armor).toBe(3);

        h.send('GoldUpdate', { gold: 250 });
        expect(h.state.selfPlayer.gold).toBe(250);
        h.send('ManaUpdate', { mp: 20, maxMp: 60 });
        expect([h.state.selfPlayer.hasMana, h.state.selfPlayer.mp, h.state.selfPlayer.maxMp]).toEqual([true, 20, 60]);
        h.send('ExpUpdate', { level: 3, exp: 40, expToNext: 300 });
        expect([h.state.selfPlayer.level, h.state.selfPlayer.exp, h.state.selfPlayer.expToNext]).toEqual([3, 40, 300]);

        let leveled = null;
        h.state.selfPlayer.on('level_up', (lvl) => { leveled = lvl; });
        h.send('LevelUp', { level: 4 });
        expect(leveled).toBe(4);
        leveled = null;
        h.send('LevelUp'); // no payload
        expect(leveled).toBe(3);
    });

    it('catalogs: the SkillCatalog payload is the array itself', () => {
        const h = makeHarness();
        h.send('SkillCatalog', [{ templateId: 2, name: 'B' }, { templateId: 1, name: 'A' }]);
        expect(h.state.hotbar.skills[0].name).toBe('A');
        h.send('BuffCatalog', [{ buffId: 'x', name: 'X', tooltipLines: null }]);
        expect(h.state.buffCatalog.getEntry('x').name).toBe('X');
    });

    it('a real server Inventory with explicit nulls does not break anything', () => {
        const h = makeHarness();
        h.send('Inventory', { items: [
            { objectId: 1, templateId: 5, name: 'Iron Sword', equipSlot: 'Weapon', slot: null, itemStats: { attackDamage: 5 }, description: null, price: 40 },
            { objectId: 2, templateId: 14, name: 'Log', equipSlot: null, slot: null, itemStats: null, stackable: true, count: 3, price: 2 },
            { objectId: 3, templateId: 9, name: 'Robe', equipSlot: 'Armor', slot: 'Armor', itemStats: { armor: 2 }, price: 9 }],
        stats: { armor: 2 } });
        expect(h.state.inventory.bagItems().length).toBe(2);
        expect(h.state.inventory.equippedInSlot('Armor').name).toBe('Robe');
        expect(h.state.inventory.equippedInSlot('Weapon')).toBeNull();
    });

    it('AutoBattleStatus goes to whoever listens, a missing payload reads as empty', () => {
        const h = makeHarness();
        h.send('AutoBattleStatus', { enabled: true, status: 'fighting', reason: '', targetId: -3, skills: [2, 3], ack: 7 });
        expect(h.events[0][0]).toBe('auto_battle_status');
        expect(h.events[0][1]).toEqual({ enabled: true, status: 'fighting', reason: '', targetId: -3, skills: [2, 3], ack: 7 });
        h.send('AutoBattleStatus');
        expect(h.events[1][1]).toEqual({});
    });

    it('SessionReplaced is announced and the state is left to the app', () => {
        const h = makeHarness();
        h.send('SessionReplaced', { reason: 'another login' });
        expect(h.events).toEqual([['session_replaced', 'another login']]);
        h.send('SessionReplaced'); // the payload is optional
        expect(h.events[1]).toEqual(['session_replaced', '']);
        expect(h.state.isInGame()).toBe(true);
    });

    it('SessionReplaced gets through even without a character in play', () => {
        const h = makeHarness({ begin: false });
        h.send('SessionReplaced', { reason: 'x' });
        expect(h.events).toEqual([['session_replaced', 'x']]);
    });
});
