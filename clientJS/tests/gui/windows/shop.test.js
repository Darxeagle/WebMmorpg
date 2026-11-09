import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ListRow } from '../../../src/gui/windows/parts.js';
import { sellOffer } from '../../../src/gui/windows/shop.js';
import { makeHarness, findAll, labelWith, labels, tap, item } from './harness.js';

let t;
beforeEach(() => { t = makeHarness(); });
afterEach(() => t.dispose());

const win = () => t.windows.windows.shop.win;
const panel = () => win().panel;
const rows = () => findAll(panel(), (w) => w instanceof ListRow);
const rowTexts = (action) => rows().filter((r) => r.action.label.text === action).map((r) => r.label.text);
const rowFor = (str) => rows().find((r) => r.label.text === str);

const STOCK = [
    { templateId: 1, name: 'Health Potion', price: 25 },
    { templateId: 2, name: 'Short Sword', price: 100 },
];

function openShop(gold = 60) {
    t.state.shop.setData({ merchantId: -7, npcName: 'Brom the Smith', npcDescription: 'Sells blades.', gold, items: STOCK });
}

describe('shop window', () => {
    it('titles the window with the merchant, shows the description and the gold line', () => {
        openShop();
        expect(win().isOpen()).toBe(true);
        expect(labelWith(panel(), 'Brom the Smith')).toBeTruthy();
        expect(labelWith(panel(), 'Sells blades.')).toBeTruthy();
        expect(labelWith(panel(), 'Your gold: 60')).toBeTruthy();
    });

    it('falls back to "Merchant" and has no description line when it is empty', () => {
        t.state.shop.setData({ merchantId: -7, gold: 0, items: [] });
        expect(labelWith(panel(), 'Merchant')).toBeTruthy();
        expect(rows()).toEqual([]);
        expect(labels(panel())).toContain('No items for sale');
        expect(labels(panel())).toContain('Nothing to sell');
        expect(labels(panel())).not.toContain('Sells blades.');
    });

    it('lists the stock with prices and disables Buy when gold is below the price', () => {
        openShop(60);
        expect(rowTexts('Buy')).toEqual(['\Health Potion — 25 gold', '\Short Sword — 100 gold']);
        const [potion, sword] = rows();
        expect(potion.action.enabled).toBe(true);
        expect(sword.action.enabled).toBe(false);
    });

    it('sends BuyItem for one unit and nothing from a disabled row', () => {
        openShop(60);
        const [potion, sword] = rows();
        tap(t, potion.action);
        tap(t, sword.action); // disabled: the tap is swallowed
        expect(t.commands.of('buyItem')).toEqual([[-7, 1, 1]]);
    });

    it('lists only sellable bag stacks at the half-price offer, with a per-unit price for stacks', () => {
        t.state.inventory.setAll([
            item({ objectId: 21, name: 'Health Potion', templateId: 1, stackable: true, count: 4, price: 25 }),
            item({ objectId: 22, name: 'Rusty Dagger', templateId: 4, stackable: false, price: 1 }),
            item({ objectId: 23, name: 'Quest Token', templateId: 17, stackable: false, price: 0 }),
            item({ objectId: 24, name: 'Short Sword', templateId: 2, stackable: false, price: 100, slot: 'Weapon' }),
        ], {});
        openShop();
        expect(rowTexts('Sell')).toEqual(['\Health Potion x4 — 12 gold/ea', '\Rusty Dagger — 1 gold']);
        tap(t, rows().find((r) => r.action.label.text === 'Sell').action);
        expect(t.commands.of('sellItem')).toEqual([[-7, 21, 1]]);
    });

    it('re-renders the sell list on every Inventory update while open', () => {
        openShop();
        expect(labels(panel())).toContain('Nothing to sell');
        t.state.inventory.setItems([item({ objectId: 31, price: 10, stackable: false, name: 'Rock' })]);
        expect(rowTexts('Sell')).toHaveLength(1);
        t.state.inventory.setItems([]);
        expect(rowTexts('Sell')).toHaveLength(0);
        expect(labels(panel())).toContain('Nothing to sell');
    });

    it('applies the sell price rule', () => {
        expect(sellOffer(1)).toBe(1);
        expect(sellOffer(0.4)).toBe(1);
        expect(sellOffer(25)).toBe(12);
        expect(sellOffer(100)).toBe(50);
    });

    it('re-renders the stock when the server refreshes the shop (after a purchase)', () => {
        openShop(60);
        t.state.shop.setData({ merchantId: -7, npcName: 'Brom the Smith', gold: 30, items: STOCK });
        expect(labelWith(panel(), 'Your gold: 30')).toBeTruthy();
        expect(rows()[0].action.enabled).toBe(true);
        t.state.shop.setData({ merchantId: -7, npcName: 'Brom the Smith', gold: 20, items: STOCK });
        expect(rows()[0].action.enabled).toBe(false);
    });

    it('closes with the model', () => {
        openShop();
        t.state.shop.clear();
        expect(win().isOpen()).toBe(false);
    });

    it('stacks the two lists in one column, in a wide window too', () => {
        openShop(500);
        t.gui.flush();
        const p = { x: 0, y: 0 };
        const q = { x: 0, y: 0 };
        for (const size of [[800, 600, 1], [375, 812, 0.67]]) {
            t.resize(...size);
            t.gui.flush();
            labelWith(panel(), 'SELL').globalPos(p);
            rowFor('\Health Potion — 25 gold').globalPos(q);
            expect(p.x).toBeCloseTo(q.x, 0); // same left edge
            expect(p.y).toBeGreaterThan(q.y); // SELL under the stock rows
        }
    });

    it('wraps a long row text to the space left of the button', () => {
        t.state.shop.setData({ merchantId: -7, npcName: 'Brom', gold: 500, items: [{ templateId: 25, name: 'Blessed Lantern Oil with a very long name that must wrap', price: 25 }] });
        const [row] = rows();
        expect(row.label.w).toBeLessThanOrEqual(row.w - row.action.w - 20);
        expect(row.h).toBeGreaterThanOrEqual(row.label.h + 12);
    });
});
