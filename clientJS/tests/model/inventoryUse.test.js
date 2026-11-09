// The use-item half of the inventory model (port of the use_of / is_usable part of inventory_model.gd).
import { describe, it, expect } from 'vitest';
import { InventoryModel } from '../../src/model/inventoryModel.js';

const POTION = { objectId: 11, name: 'Health Potion', use: { healHp: 50, healPct: 0, cooldownMs: 15000, cooldownGroup: 'potion' } };
const SWORD = { objectId: 12, name: 'Short Sword', use: null };
const WORN = { objectId: 13, name: 'Worn Potion?', slot: 'Armor', use: { healHp: 5 } };

describe('inventory model: use', () => {
    it('useOf / isUsable: only a bag item with use parameters (null or absent = not usable, worn = not usable)', () => {
        const inv = new InventoryModel();
        expect(InventoryModel.useOf(POTION)).toEqual(POTION.use);
        expect(InventoryModel.useOf(SWORD)).toBe(null);
        expect(InventoryModel.useOf({ objectId: 1 })).toBe(null);
        expect(InventoryModel.useOf(null)).toBe(null);
        expect(inv.isUsable(POTION)).toBe(true);
        expect(inv.isUsable(SWORD)).toBe(false);
        expect(inv.isUsable({ objectId: 1 })).toBe(false);
        expect(inv.isUsable(WORN)).toBe(false);
    });
});
