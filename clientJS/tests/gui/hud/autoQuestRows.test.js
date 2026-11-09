// The glowing tracker rows of the auto quests the game offers by itself (gui/hud/autoQuestRows.js): one row per offered quest, first in the quest tracker,
// gone when the list no longer holds the quest; a tap asks the windows to open the offer (hud 'openAutoQuest').
import { describe, it, expect, afterEach } from 'vitest';
import { createHudGui } from '../../../src/gui/hud/index.js';
import { BREATHE_MIN } from '../../../src/gui/hud/playerStatus.js';
import { AutoQuestNote } from '../../../src/gui/hud/autoQuestRows.js';
import { AUTO_QUEST_KICKER } from '../../../src/logic/autoQuest.js';
import { panelStyles } from '../../../src/gui/core/theme.js';
import { guiScaleFor } from '../../../src/core/uiScale.js';
import { makeHudEnv } from './hudEnv.js';

const OFFER = { questId: 90, name: 'Устал, пойду доложусь', description: 'Доложиться констеблю.', text: 'Уф, руки гудят.', objectiveKind: 'None', turnInNpcName: 'Констебль Хейл', rewardGold: 5, rewardExp: 20 };
const SECOND = { ...OFFER, questId: 91, name: 'Second quest' };

let env;
let hud;
afterEach(() => env.dispose());

function build({ portrait = false } = {}) {
    env = portrait ? makeHudEnv({ w: 390, h: 844, scale: guiScaleFor(390, 844) }) : makeHudEnv({ w: 800, h: 600 });
    env.state.beginSession(1);
    env.state.isGuest = false;
    hud = createHudGui({ gui: env.gui, state: env.state, renderer: env.renderer, clock: env.clock });
    hud.setActive(true);
    env.frame();
    env.frame();
}

const offer = (...quests) => {
    env.state.quest.setAutoOffers({ quests });
    env.frame();
    env.frame();
};
const rows = () => hud.parts.autoQuests.rows;
const shown = () => rows().filter((r) => r.visible);
const activeQuest = { questId: 5, name: 'Rats', state: 'Active', progress: 0, target: 3, objectiveKind: 'Kill', objectiveTargetName: 'Rat' };

describe('the auto quest rows', () => {
    it('are not there before the server offers anything, and the tracker takes no room', () => {
        build();
        expect(rows()).toHaveLength(0);
        expect(hud.parts.tracker.widget.visible).toBe(false);
    });

    it('an offer shows a row: the kicker over the quest name, in the tracker, which shows itself for it', () => {
        build();
        offer(OFFER);
        const [row] = shown();
        expect(row).toBeInstanceOf(AutoQuestNote);
        expect(row.kicker.text).toBe(AUTO_QUEST_KICKER);
        expect(row.label.text).toBe('Устал, пойду доложусь');
        expect(row.questId).toBe(90);
        expect(row.parent).toBe(hud.parts.tracker.widget); // pinned: a direct child of the tracker's list
        expect(hud.parts.tracker.widget.visible).toBe(true);
        expect(row.h).toBeGreaterThan(0);
        expect(row.w).toBe(hud.parts.tracker.width());
    });

    it('is a gold-edged plate with a halo that breathes between a dim and the full strength', () => {
        build();
        offer(OFFER);
        const [row] = shown();
        expect(row.style).toBe(panelStyles.hudNewGlass); // the HUD tracker is always the glass look
        expect(row.interactive).toBe(true); // it takes the tap (a quest row does not)
        expect(row.glow.visible).toBe(true);
        const seen = new Set();
        for (let i = 0; i < 40; i++) {
            env.frame(100);
            expect(row.glow.alpha).toBeGreaterThanOrEqual(BREATHE_MIN - 1e-9);
            expect(row.glow.alpha).toBeLessThanOrEqual(1 + 1e-9);
            seen.add(row.glow.alpha.toFixed(2));
        }
        expect(seen.size).toBeGreaterThan(5); // it moves
    });

    it('sits above the quest rows, whatever the order the packets came in', () => {
        build();
        env.state.quest.setLog({ quests: [activeQuest] });
        offer(OFFER);
        const list = hud.parts.tracker.widget;
        const at = (w) => list.children.indexOf(w);
        const entry = hud.parts.tracker.entries[0].panel;
        expect(entry.visible).toBe(true);
        expect(at(shown()[0])).toBeLessThan(at(entry));
    });

    it('goes when the list no longer holds the quest: the row hides, the halo stops, an empty tracker takes no room', () => {
        build();
        offer(OFFER);
        const [row] = shown();
        offer();
        expect(shown()).toHaveLength(0);
        expect(row.visible).toBe(false);
        expect(row.glow.visible).toBe(false);
        expect(row.glow._updating).toBe(false); // off the gui's per-frame list: nothing keeps redrawing
        expect(hud.parts.tracker.widget.visible).toBe(false);
    });

    it('after Accept the quest is an ordinary tracker line and the row is gone', () => {
        build();
        offer(OFFER);
        env.state.quest.setLog({ quests: [{ questId: 90, name: OFFER.name, state: 'Active', objectiveKind: 'None', turnInNpcName: 'Констебль Хейл', readyToTurnIn: true }] });
        offer(); // the offer list follows without it
        const [entry] = hud.parts.tracker.entries;
        expect(entry.qname.text).toBe('Устал, пойду доложусь');
        expect(entry.qobj.text).toBe('Turn in to Констебль Хейл');
        expect(shown()).toHaveLength(0);
        expect(hud.parts.tracker.widget.visible).toBe(true);
    });

    it('one row per offered quest; a shorter list hides the extra row and the first one shows what is left', () => {
        build();
        offer(OFFER, SECOND);
        expect(shown().map((r) => r.label.text)).toEqual(['Устал, пойду доложусь', 'Second quest']);
        expect(shown().map((r) => r.questId)).toEqual([90, 91]);
        offer(SECOND);
        expect(shown().map((r) => [r.questId, r.label.text])).toEqual([[91, 'Second quest']]);
        offer(OFFER, SECOND);
        expect(shown()).toHaveLength(2); // the pooled row comes back
    });

    it('a tap on a row emits openAutoQuest with ITS quest id (and nothing when the row has none)', () => {
        build();
        const got = [];
        hud.events.on('openAutoQuest', (id) => got.push(id));
        offer(OFFER, SECOND);
        const [a, b] = shown();
        b.onTap();
        a.onTap();
        expect(got).toEqual([91, 90]);
        offer();
        a.onTap(); // a hidden row cannot be tapped; if it ever were, it names no quest
        expect(got).toEqual([91, 90]);
    });

    it('a repeated list with the same quest keeps the halo going (it does not restart)', () => {
        build();
        offer(OFFER);
        const [row] = shown();
        for (let i = 0; i < 5; i++) env.frame(100);
        const before = row.glow._phase;
        offer(OFFER);
        expect(row.glow._phase).toBeGreaterThanOrEqual(before);
    });

    it('the upright HUD gives the row the glass look and the narrow tracker width', () => {
        build({ portrait: true });
        offer(OFFER);
        const [row] = shown();
        expect(row.style).toBe(panelStyles.hudNewGlass);
        expect(row.kicker.style.stroke).toBeDefined();
        expect(row.w).toBe(hud.parts.tracker.width());
        expect(row.w).toBeLessThan(230);
    });

    it('is torn down with the HUD (no row left on the per-frame list)', () => {
        build();
        offer(OFFER);
        const [row] = shown();
        hud.dispose();
        expect(row.destroyed).toBe(true);
        env.frame(); // the gui drops destroyed widgets from its active list
        env.state.quest.setAutoOffers({ quests: [] }); // a model event after dispose reaches nobody
    });
});
