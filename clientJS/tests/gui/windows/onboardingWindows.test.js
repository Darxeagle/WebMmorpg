// Layer B of the onboarding port: the inventory Use button's cooldown countdown and the repeatable-quest states of the quest windows.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buttonText, useButtonLabel } from '../../../src/logic/itemUseText.js';
import { timesCompletedLine } from '../../../src/logic/questObjectiveText.js';
import { USE_TICK_MS } from '../../../src/gui/windows/inventory.js';
import { makeHarness, findAll, labelWith, labels, tap, item } from './harness.js';

const REPEATABLE_TAG = 'Repeatable';
const REPEATABLE_DONE_TODAY = 'Done today';
let t;
let now;
beforeEach(() => { now = 1000; t = makeHarness({ clock: { now: () => now } }); });
afterEach(() => t.dispose());

describe('inventory Use button cooldown', () => {
    const win = () => t.windows.windows.inventory.win.panel;
    const cells = () => findAll(win(), (w) => w.item && w.tooltip);
    const open = () => t.hudEvents.emit('openWindow', 'inventory');
    const use = { healHp: 50, healPct: 0, cooldownMs: 15000, cooldownGroup: 'potion' };
    const potion = () => item({ objectId: 11, name: 'Health Potion', stackable: true, count: 3, use });
    const useButton = () => findAll(win(), (w) => w.label && w.label.text.startsWith(useButtonLabel()))[0] || null;
    const ticker = () => findAll(win(), (w) => w.name === 'UseTicker')[0] || null;
    const elapse = (ms) => { now += ms; t.gui.update(Math.max(ms, USE_TICK_MS)); };

    it('shows the seconds left and is disabled while the item group cools down, then comes back by itself', () => {
        t.state.inventory.setAll([potion()], {});
        t.state.inventory.noteUsed('Health Potion', 'potion', 15000, 1000);
        open();
        tap(t, cells()[0]);
        expect(useButton().label.text).toBe(buttonText(15000));
        expect(useButton().enabled).toBe(false);
        tap(t, useButton());
        expect(t.commands.of('useItem')).toEqual([]); // a disabled button swallows the tap
        elapse(5000);
        expect(useButton().label.text).toBe(buttonText(10000));
        expect(useButton().enabled).toBe(false);
        elapse(10000);
        expect(useButton().label.text).toBe(useButtonLabel());
        expect(useButton().enabled).toBe(true);
        tap(t, useButton());
        expect(t.commands.of('useItem')).toEqual([[11]]);
    });

    it('the width of the button does not change with the countdown text', () => {
        t.state.inventory.setAll([potion()], {});
        open();
        tap(t, cells()[0]);
        const idle = useButton().w;
        t.state.inventory.noteUsed('Health Potion', 'potion', 15000, 1000); // ItemUsed while the window is open
        expect(useButton().label.text).toBe(buttonText(15000));
        expect(useButton().w).toBe(idle);
        elapse(6000);
        expect(useButton().w).toBe(idle);
    });

    it('runs a ticker only while a cooldown is running: an idle window has none, and it leaves the update list when done', () => {
        t.state.inventory.setAll([potion()], {});
        open();
        tap(t, cells()[0]);
        expect(ticker()).toBe(null);
        t.state.inventory.noteUsed('Health Potion', 'potion', 2000, 1000);
        const tk = ticker();
        expect(tk).toBeTruthy();
        expect(tk._updating).toBe(true);
        elapse(2500);
        expect(tk._updating).toBe(false);
        expect(useButton().enabled).toBe(true);
    });

    it('an item of another cooldown group stays usable', () => {
        const bandage = item({ objectId: 14, name: 'Bandage', use: { healHp: 5, cooldownMs: 1000, cooldownGroup: 'bandage' } });
        t.state.inventory.setAll([potion(), bandage], {});
        t.state.inventory.noteUsed('Health Potion', 'potion', 15000, 1000);
        open();
        tap(t, cells()[1]);
        expect(useButton().label.text).toBe(useButtonLabel());
        expect(useButton().enabled).toBe(true);
    });
});

describe('repeatable quests in the quest windows', () => {
    const OFFER = { questId: 9, name: 'Wolf Bounty', description: 'Thin the pack.', text: 'Again.', minLevel: 1, meetsLevel: true, objectiveKind: 'Kill', objectiveTargetName: 'Wolf', repeatable: true };
    const ACTIVE = { questId: 9, name: 'Wolf Bounty', description: 'Keep going.', objectiveKind: 'Kill', objectiveTargetName: 'Wolf', progress: 1, target: 3, readyToTurnIn: false, repeatable: true };
    const dialogue = () => t.windows.windows.questDialogue.win.panel;
    const log = () => t.windows.windows.questLog.win.panel;

    it('the dialogue wears the tag in the offer, in progress and on completion; a plain quest has none', () => {
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Board', offerable: [OFFER], active: [] });
        expect(labelWith(dialogue(), REPEATABLE_TAG)).toBeTruthy();
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Board', offerable: [], active: [ACTIVE] });
        expect(labelWith(dialogue(), REPEATABLE_TAG)).toBeTruthy();
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Board', offerable: [], active: [{ ...ACTIVE, progress: 3, readyToTurnIn: true, completionText: 'Done.' }] });
        expect(labelWith(dialogue(), REPEATABLE_TAG)).toBeTruthy();
        t.state.quest.setDialogue({ npcId: -6, npcName: 'Board', offerable: [{ ...OFFER, repeatable: false }], active: [] });
        expect(labelWith(dialogue(), REPEATABLE_TAG)).toBe(null);
    });

    it('the log tags a bounty; handed in it reads "done today" and, from the second time, the times-completed line', () => {
        const bounty = { questId: 7, name: 'Wolf Bounty', description: 'Again.', repeatable: true, objectiveKind: 'Kill', objectiveTargetName: 'Wolf', progress: 1, target: 5 };
        t.state.quest.setLog({
            quests: [
                { ...bounty, state: 'Active' },
                { ...bounty, questId: 8, name: 'Done Once', state: 'Completed', timesCompleted: 1 },
                { ...bounty, questId: 9, name: 'Done Often', state: 'Completed', timesCompleted: 3 },
                { questId: 10, name: 'Plain', state: 'Completed' },
            ],
        });
        t.hudEvents.emit('openWindow', 'quests');
        const text = labels(log());
        expect(text.filter((s) => s === REPEATABLE_TAG)).toHaveLength(3);
        expect(text).toContain('Wolf Bounty — 1/5');
        expect(text).toContain(`Done Once — ${REPEATABLE_DONE_TODAY}`);
        expect(text).toContain(`Done Often — ${REPEATABLE_DONE_TODAY}`);
        expect(text).toContain('Plain — completed');
        const line = timesCompletedLine({ ...bounty, state: 'Completed', timesCompleted: 3 });
        expect(line).not.toBe('');
        expect(text.filter((s) => s === line)).toHaveLength(1); // only the third-time card carries it
    });
});
