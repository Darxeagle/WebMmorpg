import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { panelStyles } from '../../../src/gui/core/theme.js';
import { makeHarness, findAll, labelWith, labels, buttonWith, tap, item } from './harness.js';

let t;
beforeEach(() => { t = makeHarness(); });
afterEach(() => t.dispose());

const win = () => t.windows.windows.inventory.win.panel;
const allCells = () => findAll(win(), (w) => w.item && w.tooltip);
/** The bag cells (stacks not worn) and the paper-doll cells holding a worn item. */
const cells = () => allCells().filter((c) => !c.item.slot);
const worn = () => allCells().filter((c) => c.item.slot);
const open = () => t.hudEvents.emit('openWindow', 'inventory');

const BAG = [
    item({ objectId: 11, templateId: 1, name: 'Health Potion', stackable: true, count: 3, price: 20, description: 'Restores 50 health.' }),
    item({ objectId: 12, templateId: 2, name: 'Short Sword', stackable: false, count: 1, equipSlot: 'Weapon', price: 10, itemStats: { attackDamage: 5 } }),
    item({ objectId: 13, templateId: 3, name: 'Leather Armor', stackable: false, equipSlot: 'Armor', slot: 'Armor', itemStats: { armor: 4 } }),
];

describe('inventory window', () => {
    it('shows the bag (not the worn gear), the level and the summed bonuses', () => {
        t.state.selfPlayer.level = 7;
        t.state.inventory.setAll(BAG, { armor: 4 });
        open();
        expect(cells().map((c) => c.item.name)).toEqual(['Health Potion', 'Short Sword']);
        const text = labels(win());
        expect(text).toContain('Armor: +4');
        expect(text).toContain('7');
        expect(worn().map((c) => c.item.name)).toEqual(['Leather Armor']); // worn in the Armor cell of the paper doll
        expect(text).toContain('Weapon'); // the empty slot is named by its slot
        expect(text).toContain('3'); // the stack count in the corner of the cell
        expect(text).toContain('2 items'); // the tab strip counts the bag stacks
        expect(buttonWith(win(), 'Unequip')).toBe(null); // nothing selected: no action yet
    });

    it('draws the Lineage layout: a 3 x 3 paper doll with two real slots, a bag grid 6 across with empty cells, the gold footer', () => {
        t.state.selfPlayer.gold = 1234;
        t.state.inventory.setAll(BAG, {});
        open();
        const doll = findAll(win(), (w) => w.alpha === 0.45);
        expect(doll).toHaveLength(7); // the cells the server has no slot for: dimmed and inert
        expect(doll.every((c) => !c.interactive)).toBe(true);
        const grid = t.windows.windows.inventory.win.content.children.find((c) => c.scrollable);
        const gridCells = grid.content.children[0].children;
        expect(gridCells.length % 6).toBe(0); // whole rows of 6, empty cells included
        expect(gridCells.length).toBeGreaterThan(2);
        expect(labelWith(win(), '1,234') || labelWith(win(), '1234')).toBeTruthy();
        expect(labelWith(win(), 'Gold')).toBeTruthy();
    });

    it('says so when there are no bonuses or no items', () => {
        open();
        expect(labelWith(win(), 'No equipment bonuses')).toBeTruthy();
        expect(labelWith(win(), '0 items')).toBeTruthy();
        expect(cells()).toHaveLength(0);
        expect(buttonWith(win(), 'Equip')).toBe(null);
        expect(buttonWith(win(), 'Unequip')).toBe(null);
    });

    it('selects on tap, deselects on the second tap and shows the detail bar', () => {
        t.state.inventory.setAll(BAG, {});
        open();
        tap(t, cells()[0]);
        expect(t.windows.windows.inventory.selectedId()).toBe(11);
        expect(labelWith(win(), 'Health Potion x3')).toBeTruthy();
        expect(labelWith(win(), 'Restores 50 health. — 20 gold')).toBeTruthy();
        expect(buttonWith(win(), 'Equip')).toBe(null); // a potion is not gear
        expect(cells()[0].style).toBe(panelStyles.itemCellSel);
        expect(cells()[1].style).toBe(panelStyles.itemCell); // an item cell: the thick border, not selected
        tap(t, cells()[0]);
        expect(t.windows.windows.inventory.selectedId()).toBe(null);
        expect(labelWith(win(), 'Health Potion x3')).toBe(null);
    });

    it('joins stats and lore with a dash and sends Equip with the object id', () => {
        t.state.inventory.setAll([{ ...BAG[1], description: 'A plain blade.' }, BAG[2]], {});
        open();
        tap(t, cells()[0]);
        expect(labelWith(win(), 'Attack Damage: +5 — A plain blade. — 10 gold')).toBeTruthy();
        tap(t, buttonWith(win(), 'Equip'));
        expect(t.commands.of('equipItem')).toEqual([[12]]);
    });

    it('an item with use parameters gets an "Использовать" button that sends UseItem with its object id', () => {
        const use = { healHp: 50, healPct: 0, cooldownMs: 15000, cooldownGroup: 'potion' };
        t.state.inventory.setAll([{ ...BAG[0], use }, { ...BAG[1], use: null }], {});
        open();
        expect(buttonWith(win(), 'Использовать')).toBe(null); // nothing selected
        tap(t, cells()[0]);
        expect(buttonWith(win(), 'Equip')).toBe(null);
        tap(t, buttonWith(win(), 'Использовать'));
        expect(t.commands.of('useItem')).toEqual([[11]]);
        tap(t, buttonWith(win(), 'Использовать')); // the stack stays selected: one more tap, one more request
        expect(t.commands.of('useItem')).toEqual([[11], [11]]);
    });

    it('no use button for gear or for an item whose use is null, and Equip stays for gear', () => {
        t.state.inventory.setAll([{ ...BAG[0], use: null }, { ...BAG[1], use: { healHp: 1 } }], {});
        open();
        tap(t, cells()[0]);
        expect(buttonWith(win(), 'Использовать')).toBe(null);
        tap(t, cells()[1]); // gear: Equip wins even if the packet carried use parameters
        expect(buttonWith(win(), 'Equip')).toBeTruthy();
        expect(buttonWith(win(), 'Использовать')).toBe(null);
    });

    it('sends Unequip with the slot name after selecting the worn item', () => {
        t.state.inventory.setAll(BAG, {});
        open();
        expect(buttonWith(win(), 'Unequip')).toBe(null);
        tap(t, worn()[0]);
        expect(labelWith(win(), 'Leather Armor')).toBeTruthy();
        tap(t, buttonWith(win(), 'Unequip'));
        expect(t.commands.of('unequipItem')).toEqual([['Armor']]);
    });

    it('keeps the selection on an item that gets equipped and drops it when the item disappears', () => {
        t.state.inventory.setAll(BAG, {});
        open();
        tap(t, cells()[1]);
        expect(buttonWith(win(), 'Equip')).toBeTruthy();
        t.state.inventory.setAll([BAG[0], { ...BAG[1], slot: 'Weapon' }, BAG[2]], {}); // equipped now: leaves the bag, the selection follows it
        expect(t.windows.windows.inventory.selectedId()).toBe(12);
        expect(buttonWith(win(), 'Equip')).toBe(null);
        expect(buttonWith(win(), 'Unequip')).toBeTruthy();
        expect(cells()).toHaveLength(1);
        t.state.inventory.setAll([BAG[0], BAG[2]], {}); // gone altogether (sold): nothing to select any more
        expect(t.windows.windows.inventory.selectedId()).toBe(null);
        expect(buttonWith(win(), 'Unequip')).toBe(null);
    });

    it('draws inventory changes made while closed when it opens', () => {
        t.state.inventory.setAll(BAG, {});
        expect(t.windows.windows.inventory.win.isOpen()).toBe(false);
        open();
        expect(cells()).toHaveLength(2);
    });

    it('follows the Inventory packet while open and the level of the player', () => {
        open();
        expect(cells()).toHaveLength(0);
        t.state.inventory.setAll(BAG, { armor: 4 });
        expect(cells()).toHaveLength(2);
        expect(labelWith(win(), 'Armor: +4')).toBeTruthy();
        t.state.selfPlayer.level = 12;
        t.state.selfPlayer.gold = 77;
        t.state.selfPlayer.emit('changed');
        expect(labelWith(win(), '12')).toBeTruthy();
        expect(labelWith(win(), '77')).toBeTruthy(); // the footer's gold follows the player too
    });

    it('gives the worn gear a tooltip by hover or tap, and bag cells one for the mouse only', () => {
        t.state.inventory.setAll(BAG, {});
        open();
        const wornTip = worn()[0].tooltip();
        expect(wornTip.name).toBe('Leather Armor');
        expect(wornTip.lines.map((l) => l.text)).toEqual(['Armor: +4']);
        const cell = cells()[0];
        cell.onPointerDown({ type: 'touch' });
        expect(cell.tooltip()).toBe(null);
        cell.onEnter({ type: 'mouse' });
        expect(cell.tooltip().name).toBe('Health Potion');
        expect(cell.tooltip().meta).toBe('20 gold');
    });

    it('shows the tooltip box through the gui: tap on worn gear, hover on a bag cell, nothing for a touch tap on a cell', () => {
        t.state.inventory.setAll(BAG, {});
        open();
        tap(t, worn()[0]); // a touch tap
        expect(t.gui.tooltips.isShown).toBe(true);
        t.gui.tooltips.hide();
        tap(t, cells()[0]); // a touch tap on a bag cell selects, it does not open a tooltip
        expect(t.gui.tooltips.isShown).toBe(false);
        const g = { x: 0, y: 0 };
        cells()[0].globalPos(g);
        t.host.fire('pointermove', { pointerType: 'mouse', pointerId: 1, buttons: 0, clientX: g.x + 10, clientY: g.y + 10 });
        expect(t.gui.tooltips.isShown).toBe(true);
    });

    it('scrolls a long bag and keeps the selection and the scroll position across a change', () => {
        const many = Array.from({ length: 60 }, (_, i) => item({ objectId: 100 + i, templateId: 1 + (i % 10), name: `Thing ${i}`, stackable: false }));
        t.state.inventory.setAll(many, {});
        open();
        const sv = t.windows.windows.inventory.win.content.children.find((c) => c.scrollable);
        expect(sv).toBeTruthy();
        expect(sv.maxOffset).toBeGreaterThan(0);
        sv.scrollTo(150);
        t.state.inventory.setAll(many.slice(0, 59), {});
        const sv2 = t.windows.windows.inventory.win.content.children.find((c) => c.scrollable);
        expect(sv2.offset).toBe(150);
    });

    it('keeps the detail bar in view under a long bag', () => {
        const many = Array.from({ length: 60 }, (_, i) => item({ objectId: 100 + i, templateId: 1 + (i % 10), name: `Thing ${i}`, stackable: false }));
        t.state.inventory.setAll(many, {});
        open();
        tap(t, cells()[0]);
        const body = t.windows.windows.inventory.win.content;
        const bar = findAll(body, (w) => w.h === 64 && labelWith(w, 'Thing 0'))[0];
        expect(bar).toBeTruthy(); // the detail bar sits under the scrolling grid, inside the window
        expect(body.y + bar.y + bar.h).toBeLessThanOrEqual(win().h);
    });

    it('forgets the selection when the session resets', () => {
        t.state.inventory.setAll(BAG, {});
        open();
        tap(t, cells()[0]);
        t.state.beginSession(2);
        expect(t.windows.windows.inventory.selectedId()).toBe(null);
    });
});
