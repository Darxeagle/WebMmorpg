import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ListRow, ToggleStrip } from '../../../src/gui/windows/parts.js';
import { LogCard, DIM_ALPHA, JOURNAL_TITLE, SECTION_LABELS, SECTION_ACHIEVEMENTS, SECTION_DISCOVERIES } from '../../../src/gui/windows/journal.js';
import { recipeDetails, NOTHING_TO_CRAFT } from '../../../src/gui/windows/craft.js';
import { Bar } from '../../../src/gui/render/bar.js';
import { EMPTY_DISCOVERIES, EMPTY_ACHIEVEMENTS } from '../../../src/logic/discoveryText.js';
import { makeHarness, findAll, find, labelWith, labels, buttonWith, tap } from './harness.js';

let t;
beforeEach(() => { t = makeHarness(); });
afterEach(() => t.dispose());

const win = (name) => t.windows.windows[name].win;
const panel = (name) => win(name).panel;
const rowsOf = (root) => findAll(root, (w) => w instanceof ListRow);

describe('craft window', () => {
    const RECIPES = [
        {
            recipeId: 3, name: 'Iron Sword', resultTemplateId: 20, resultItemName: 'Iron Sword', minLevel: 1, meetsLevel: true, canCraft: true,
            ingredients: [{ templateId: 5, name: 'Iron Ore', need: 3, have: 4 }, { templateId: 6, name: 'Leather', need: 1, have: 1 }],
        },
        {
            recipeId: 4, name: 'Steel Helm', resultTemplateId: 21, resultItemName: 'Steel Helm', minLevel: 8, meetsLevel: false, canCraft: false,
            ingredients: [{ templateId: 5, name: 'Iron Ore', need: 5, have: 4 }],
        },
    ];
    const open = (recipes = RECIPES) => t.state.craft.setData({ npcId: -9, npcName: 'Smith Brom', recipes });

    it('opens from CraftOpen, titled with the NPC, one row per recipe with its Craft button', () => {
        expect(win('craft').isOpen()).toBe(false);
        open();
        expect(win('craft').isOpen()).toBe(true);
        expect(labelWith(panel('craft'), 'Smith Brom')).toBeTruthy();
        const rows = rowsOf(panel('craft'));
        expect(rows.map((r) => r.label.text)).toEqual(['Iron Sword', 'Steel Helm']);
        expect(rows.every((r) => r.action.label.text === 'Craft')).toBe(true);
    });

    it('lists what it makes, every ingredient as have/need (red while short) and the level it needs', () => {
        open();
        const [sword, helm] = rowsOf(panel('craft'));
        expect(sword.detailLabels.map((l) => l.text)).toEqual(['Makes: Iron Sword', 'Iron Ore 4/3', 'Leather 1/1']);
        expect(helm.detailLabels.map((l) => l.text)).toEqual(['Makes: Steel Helm', 'Iron Ore 4/5', 'Requires level 8']);
        const color = (l) => l.style.color;
        expect(color(sword.detailLabels[1])).toBe(color(sword.detailLabels[0])); // enough: plain
        expect(color(helm.detailLabels[1])).not.toBe(color(helm.detailLabels[0])); // short: error colour
        expect(color(helm.detailLabels[2])).toBe(color(helm.detailLabels[1]));
    });

    it('the Craft button is on only when the server says canCraft, and sends CraftItem for that recipe', () => {
        open();
        const [sword, helm] = rowsOf(panel('craft'));
        expect(sword.action.enabled).toBe(true);
        expect(helm.action.enabled).toBe(false);
        tap(t, helm.action);
        expect(t.commands.of('craftItem')).toEqual([]);
        tap(t, sword.action);
        expect(t.commands.of('craftItem')).toEqual([[-9, 3]]);
        tap(t, sword.action); // the window stays: one more press, one more request
        expect(t.commands.of('craftItem')).toEqual([[-9, 3], [-9, 3]]);
    });

    it('a fresh CraftOpen refreshes the rows in place (the have counts and the button) without closing the window', () => {
        open();
        open([{ ...RECIPES[1], meetsLevel: true, canCraft: true, ingredients: [{ templateId: 5, name: 'Iron Ore', need: 5, have: 5 }] }]);
        expect(win('craft').isOpen()).toBe(true);
        const rows = rowsOf(panel('craft'));
        expect(rows).toHaveLength(1);
        expect(rows[0].detailLabels.map((l) => l.text)).toEqual(['Makes: Steel Helm', 'Iron Ore 5/5']);
        expect(rows[0].action.enabled).toBe(true);
    });

    it('says so when the NPC teaches nothing, falls back to a generic title, and closes with the model', () => {
        t.state.craft.setData({ npcId: -9, recipes: [] });
        expect(labels(panel('craft'))).toContain(NOTHING_TO_CRAFT);
        expect(labelWith(panel('craft'), 'Crafting')).toBeTruthy();
        t.state.craft.clear();
        expect(win('craft').isOpen()).toBe(false);
    });

    it('is exclusive with the other windows and is opened by windows.open("craft") from the data it holds', () => {
        t.state.craft.setData({ npcId: -9, npcName: 'Smith Brom', recipes: RECIPES });
        t.hudEvents.emit('openWindow', 'inventory');
        expect(win('craft').isOpen()).toBe(false);
        t.windows.open('craft');
        expect(win('craft').isOpen()).toBe(true);
        expect(win('inventory').isOpen()).toBe(false);
    });

    it('recipeDetails tolerates a recipe with no ingredients list and junk entries', () => {
        expect(recipeDetails({ name: 'x' })).toEqual([]);
        expect(recipeDetails({ resultItemName: 'Bread', ingredients: [null, 'x', { name: 'Flour', need: 2, have: 0 }] }))
            .toEqual([{ text: 'Makes: Bread', lacking: false }, { text: 'Flour 0/2', lacking: true }]);
    });
});

describe('journal window', () => {
    const DISCOVERIES = [
        { id: 1, name: 'Wolf Den', xp: 60, discovered: true },
        { id: 2, name: 'Old Well', xp: 25, discovered: false },
    ];
    const ACHIEVEMENTS = [
        { id: 1, name: 'First Blood', description: 'Win a fight.', unlocked: true, title: 'Hunter' },
        { id: 2, name: 'Explorer', description: 'See every place.', unlocked: false },
    ];
    const cards = () => findAll(panel('journal'), (w) => w instanceof LogCard);
    const strip = () => find(panel('journal'), (w) => w instanceof ToggleStrip);
    const openJournal = () => t.hudEvents.emit('openWindow', 'journal');
    const feed = () => {
        t.state.discovery.setDiscoveryLog({ total: 2, discovered: 1, entries: DISCOVERIES });
        t.state.discovery.setAchievementLog({ entries: ACHIEVEMENTS });
    };

    it('is opened (and closed again) by the openWindow journal intent and is titled "Журнал"', () => {
        openJournal();
        expect(win('journal').isOpen()).toBe(true);
        expect(JOURNAL_TITLE).toBe('Журнал');
        expect(labelWith(panel('journal'), 'Журнал')).toBeTruthy();
        openJournal();
        expect(win('journal').isOpen()).toBe(false);
    });

    it('shows the strip, the N/total bar and one card per discovery in the server order; unearned ones are dimmed but named', () => {
        feed();
        openJournal();
        expect(strip().buttons.map((b) => b.label.text)).toEqual(SECTION_LABELS);
        expect(strip().selected).toBe(SECTION_DISCOVERIES);
        const bar = find(panel('journal'), (w) => w instanceof Bar);
        expect(bar.label.text).toBe('1/2');
        expect(bar.ratio).toBeCloseTo(0.5);
        expect(cards().map((c) => c.nameLabel.text)).toEqual(['Wolf Den', 'Old Well']);
        expect(cards().map((c) => c.stateLabel.text)).toEqual(['Открыто · +60 XP', 'Не открыто · +25 XP']);
        expect(cards().map((c) => c.alpha)).toEqual([1, DIM_ALPHA]);
    });

    it('the toggle switches to the achievements: description, the title line, "Получено" / "Не получено", its own N/total', () => {
        feed();
        openJournal();
        tap(t, strip().buttons[1]);
        expect(t.windows.windows.journal.section()).toBe(SECTION_ACHIEVEMENTS);
        expect(strip().selected).toBe(SECTION_ACHIEVEMENTS);
        expect(cards().map((c) => c.nameLabel.text)).toEqual(['First Blood', 'Explorer']);
        expect(cards().map((c) => c.stateLabel.text)).toEqual(['Получено', 'Не получено']);
        expect(labels(panel('journal'))).toEqual(expect.arrayContaining(['Win a fight.', 'Титул: Hunter', 'See every place.']));
        expect(labels(panel('journal')).filter((s) => s.startsWith('Титул'))).toHaveLength(1);
        expect(cards().map((c) => c.alpha)).toEqual([1, DIM_ALPHA]);
        expect(find(panel('journal'), (w) => w instanceof Bar).label.text).toBe('1/2');
        tap(t, strip().buttons[1]); // pressing the lit one keeps it lit and the section
        expect(strip().selected).toBe(SECTION_ACHIEVEMENTS);
        tap(t, strip().buttons[0]);
        expect(cards().map((c) => c.nameLabel.text)).toEqual(['Wolf Den', 'Old Well']);
    });

    it('keeps the chosen section when closed and opened again', () => {
        feed();
        openJournal();
        tap(t, strip().buttons[1]);
        openJournal();
        openJournal();
        expect(strip().selected).toBe(SECTION_ACHIEVEMENTS);
        expect(cards()).toHaveLength(2);
    });

    it('empty logs show their note and no bar', () => {
        openJournal();
        expect(labels(panel('journal'))).toContain(EMPTY_DISCOVERIES);
        expect(find(panel('journal'), (w) => w instanceof Bar)).toBe(null);
        tap(t, strip().buttons[1]);
        expect(labels(panel('journal'))).toContain(EMPTY_ACHIEVEMENTS);
    });

    it('re-renders in place while open when a log packet lands', () => {
        feed();
        openJournal();
        expect(cards()).toHaveLength(2);
        t.state.discovery.setDiscoveryLog({ total: 3, discovered: 2, entries: [...DISCOVERIES, { id: 3, name: 'Hollow Oak', xp: 10, discovered: true }] });
        expect(cards().map((c) => c.nameLabel.text)).toEqual(['Wolf Den', 'Old Well', 'Hollow Oak']);
        expect(find(panel('journal'), (w) => w instanceof Bar).label.text).toBe('2/3');
        expect(buttonWith(panel('journal'), SECTION_LABELS[0])).toBeTruthy();
    });
});
