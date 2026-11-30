// The hint director driven on a fake clock against an in-memory GameState (port of clientGodot/tests/test_hints.gd): which hint shows when, never
// twice, the quiet gap, dismiss events, the veteran rule, the off switch.
import { describe, it, expect, beforeEach } from 'vitest';
import { HintDirector, TUNING } from '../../src/app/hintDirector.js';
import { HINT_ROWS, hintIds, textFor, ttlOf } from '../../src/logic/hintCatalog.js';
import { GameState } from '../../src/model/gameState.js';
import { NpcModel } from '../../src/model/npcModel.js';
import { GroundItemModel } from '../../src/model/groundItemModel.js';
import { SCHEME_MOUSE, SCHEME_JOYSTICK } from '../../src/model/controlSettings.js';
import { createControllers, AUTOPILOT_TICK_MS } from '../../src/app/controllers/index.js';

const START = { x: 1000, y: 1000 };
const SETTLE_MS = TUNING.settleMs;
const GAP_MS = TUNING.gapMs;
const at = (p, dx, dy) => ({ x: p.x + dx, y: p.y + dy });
const row = (id) => HINT_ROWS.find((r) => r.id === id);

const POTION = {
    objectId: 9, templateId: 1, name: 'Health Potion', stackable: true, count: 2, slot: '',
    use: { healHp: 50, healPct: 0, cooldownMs: 15000, cooldownGroup: 'potion' },
};

let state;
let director;
let t; // the fake server clock (ms): the director's own clock reads it, tick() is given it
let t0;
let saves;
const clock = { now: () => t };

function make(rows) {
    director?.dispose();
    state = new GameState();
    director = new HintDirector({ state, clock, rows });
    state.beginSession(1);
    state.selfPlayer.stopAt(START);
    saves = 0;
    state.hints.on('changed', () => saves++);
}

beforeEach(() => {
    t = 100000;
    make();
});

/** The first tick of the visit (the director's start) and the one after the burst's settle time: the first free moment. */
function settle() {
    director.tick(t);
    t0 = t;
    t += SETTLE_MS;
    director.tick(t);
}

function atMs(msAfterSettle) {
    t = t0 + SETTLE_MS + msAfterSettle;
    director.tick(t);
}

const shown = () => state.hints.showing();

function monster(id, pos, extra = {}) {
    const npc = NpcModel.fromSpawn({ objectId: id, name: 'Wolf', hp: 50, maxHp: 50, kind: 'Monster', pos, ...extra });
    state.world.addNpc(npc);
    return npc;
}

function giver(id, pos, indicator = 'GoldExclamation') {
    const npc = NpcModel.fromSpawn({ objectId: id, name: 'Hale', hp: 10, maxHp: 10, kind: 'Civilian', pos, questIndicator: indicator });
    state.world.addNpc(npc);
    return npc;
}

function loot(id, pos) {
    state.world.addGroundItem(GroundItemModel.fromSpawn({ objectId: id, templateId: 3, name: 'Pelt', pos }));
}

/** first_move done: the walk was seen (dismissed or learned), and the gap after it is over when `atMs` says so. */
function afterFirstMove() {
    state.hints.markSeen('first_move');
    state.hints.settle();
}

describe('order, never twice, the gap, ttl', () => {
    it('shows nothing before the spawn burst has settled', () => {
        director.tick(t);
        t += SETTLE_MS - 100;
        director.tick(t);
        expect(shown()).toBe('');
        t += 100;
        director.tick(t);
        expect(shown()).toBe('first_move');
        expect(state.hints.showingText()).toBe(textFor(row('first_move'), SCHEME_MOUSE));
    });

    it('the text follows the control scheme', () => {
        state.controls.setScheme(SCHEME_JOYSTICK);
        settle();
        expect(state.hints.showingText()).toBe(textFor(row('first_move'), SCHEME_JOYSTICK));
    });

    it('a hint stays until its ttl, then the line is clear', () => {
        settle();
        const ttlMs = ttlOf(row('first_move')) * 1000;
        atMs(ttlMs - 200);
        expect(shown()).toBe('first_move');
        atMs(ttlMs);
        expect(shown()).toBe('');
    });

    it('a hint is never shown twice', () => {
        settle();
        atMs(ttlOf(row('first_move')) * 1000);
        for (let i = 1; i < 80; i++) {
            atMs(20000 * i);
            expect(shown(), `the walk hint came back at step ${i}`).not.toBe('first_move');
        }
    });

    it('one at a time, with the gap between, the best first', () => {
        afterFirstMove();
        monster(-1, at(START, 100, 0));
        loot(5, at(START, 0, 100));
        settle();
        expect(shown()).toBe('monster_near'); // monster (60) before loot (50)
        t += 100;
        director.noteEvent('target_selected', t); // the player learns it: this hint ends
        const ended = t;
        expect(shown()).toBe('');
        director.tick(ended + GAP_MS - 200);
        expect(shown()).toBe(''); // the quiet gap is still running
        director.tick(ended + GAP_MS);
        expect(shown()).toBe('loot_near');
    });

    it('a waiting hint whose moment passed is dropped, and is not spent', () => {
        afterFirstMove();
        state.selfPlayer.emit('level_up', 2);
        settle();
        expect(shown()).toBe('level_up');
        const wolf = monster(-1, at(START, 100, 0)); // comes into view while the level-up line is up: it has to wait
        const ended = t + ttlOf(row('level_up')) * 1000;
        director.tick(ended);
        expect(shown()).toBe('');
        director.tick(ended + GAP_MS - 1000);
        expect(shown()).toBe(''); // waiting out the gap
        state.world.removeNpc(wolf.id); // gone before the gap is over
        director.tick(ended + GAP_MS);
        expect(shown()).toBe(''); // nothing to point at: dropped
        expect(state.hints.isSeen('monster_near')).toBe(false);
        monster(-2, at(START, 100, 0));
        director.tick(ended + GAP_MS + 200);
        expect(shown()).toBe('monster_near'); // a monster back in reach: it was never spent
    });

    it('`after` waits for the hints it names', () => {
        make([
            { id: 'a', when: 'loot_near', priority: 10, text: 'а-а-а-а-а-а-а-а-а-а-а' },
            { id: 'b', when: 'loot_near', priority: 99, after: ['a'], text: 'б-б-б-б-б-б-б-б-б-б-б' },
        ]);
        loot(5, START);
        settle();
        expect(shown()).toBe('a'); // b has the higher priority but comes after a
        atMs(10000);
        expect(shown()).toBe('');
        atMs(10000 + GAP_MS);
        expect(shown()).toBe('b');
    });

    it('adding a row is all it takes', () => {
        make([{ id: 'only', when: 'hp_low', priority: 1, ttl: 5, text: 'н-н-н-н-н-н-н-н-н-н' }]);
        state.selfPlayer.hp = 10;
        settle();
        expect(shown()).toBe('only');
    });

    it('does nothing outside the world', () => {
        state.endSession();
        expect(() => director.tick(t)).not.toThrow();
        expect(shown()).toBe('');
    });
});

describe('dismiss and learned', () => {
    it('walking ends the walk hint at once', () => {
        settle();
        expect(shown()).toBe('first_move');
        state.selfPlayer.setMove(START, at(START, 300, 0), t, t + 2000);
        atMs(200);
        expect(shown()).toBe('');
        expect(state.hints.isSeen('first_move')).toBe(true);
    });

    it('having walked before the hint came up counts as learned', () => {
        director.tick(t);
        state.selfPlayer.setMove(START, at(START, 300, 0), t, t + 2000);
        t += 500;
        director.tick(t);
        state.selfPlayer.stopAt(at(START, 300, 0));
        t += SETTLE_MS;
        director.tick(t);
        expect(shown()).toBe(''); // no walk hint for somebody who is already walking
        expect(state.hints.isSeen('first_move')).toBe(true); // and it will not come at the next login either
    });

    it('a position that jumps while the burst lands is not a walk', () => {
        director.tick(t);
        state.selfPlayer.stopAt(at(START, 800, 500)); // the real spawn point replacing the placeholder
        t += 1000;
        director.tick(t);
        t += SETTLE_MS;
        director.tick(t);
        expect(shown()).toBe('first_move');
    });

    it('selecting a monster ends its hint and makes the attack hint next', () => {
        afterFirstMove();
        const wolf = monster(-1, at(START, 100, 0));
        settle();
        expect(shown()).toBe('monster_near');
        state.targeting.setTarget(wolf.id, false, false);
        expect(shown()).toBe(''); // the selection dismissed it
        director.tick(t + GAP_MS);
        expect(shown()).toBe('hostile_selected');
        state.targeting.setTarget(wolf.id, true, false);
        expect(shown()).toBe(''); // attacking dismissed that one
    });

    it('the attack hint is for a selected monster only, not for a selected civilian', () => {
        afterFirstMove();
        state.hints.markSeen('monster_near');
        const hale = giver(-3, at(START, 900, 0), 'GrayExclamation');
        settle();
        state.targeting.setTarget(hale.id, false, false);
        atMs(200);
        expect(shown()).toBe('');
    });

    it('the loot hint ends when something is picked up', () => {
        afterFirstMove();
        loot(5, at(START, 50, 0));
        state.inventory.setAll([], {});
        settle();
        expect(shown()).toBe('loot_near');
        state.inventory.setAll([{ objectId: 9, templateId: 3, name: 'Pelt', count: 1 }], {});
        expect(shown()).toBe('');
    });

    it('a pickup before the burst settled does not count', () => {
        afterFirstMove();
        director.tick(t);
        state.inventory.setAll([{ objectId: 9, templateId: 3, name: 'Pelt', count: 1 }], {}); // the inventory arrives with the burst
        loot(5, START);
        t += SETTLE_MS;
        director.tick(t);
        expect(shown()).toBe('loot_near');
    });
});

describe('the happenings', () => {
    it('a level-up shows its hint while it is recent only', () => {
        afterFirstMove();
        settle();
        state.selfPlayer.emit('level_up', 2);
        atMs(100);
        expect(shown()).toBe('level_up');

        state.beginSession(1); // a fresh visit: the same event, but too old by the time the line is free
        state.selfPlayer.stopAt(START);
        afterFirstMove();
        settle();
        state.selfPlayer.emit('level_up', 2);
        atMs(TUNING.eventWindowMs + 1000);
        expect(shown()).toBe(''); // dropped: its moment passed
    });

    it('a learned skill shows its hint first and only once', () => {
        afterFirstMove();
        settle();
        state.selfPlayer.emit('level_up', 2); // a level that opens a skill raises both events
        state.hotbar.emit('skill_learned', { templateId: 1, name: 'Heroic Strike', source: 'level', level: 2 });
        atMs(100);
        expect(shown()).toBe('skill_learned'); // the skill is what the player can act on: it goes before the level-up line
        expect(state.hints.showingText()).toContain('Skill unlocked');
        expect(state.hints.showingText()).toContain('number key'); // the mouse scheme names the number key
        atMs(100 + ttlOf(row('skill_learned')) * 1000 + 100);
        expect(shown()).toBe(''); // it ran out its ttl
        state.hotbar.emit('skill_learned', { templateId: 3, name: 'Charge', source: 'level', level: 3 });
        atMs(100 + 10100 + GAP_MS + 500); // the quiet gap is over and the second event is still recent
        expect(shown()).toBe(''); // never twice: the second skill gets the toast only
    });

    it('a new quest in the log shows the accepted hint, the first log does not', () => {
        afterFirstMove();
        state.quest.setLog({ quests: [{ questId: 1, name: 'A', state: 'Active' }] }); // the burst's log
        settle();
        expect(shown()).toBe(''); // the quests the character already had are no news
        state.quest.setLog({ quests: [{ questId: 1, name: 'A', state: 'Active' }, { questId: 2, name: 'B', state: 'Active' }] });
        atMs(200);
        expect(shown()).toBe('quest_accepted');
    });

    it('a finished quest asks to be handed in, and opening the dialogue ends it', () => {
        afterFirstMove();
        state.quest.setLog({ quests: [{ questId: 1, name: 'A', state: 'Active', readyToTurnIn: true }] });
        settle();
        expect(shown()).toBe('quest_ready');
        state.quest.setDialogue({ npcId: -3, npcName: 'Hale', offerable: [], active: [] });
        expect(shown()).toBe('');
    });

    it('a quest giver with the gold mark in reach, and only in reach', () => {
        afterFirstMove();
        const far = giver(-2, at(START, 700, 0));
        settle();
        expect(shown()).toBe(''); // too far
        state.world.removeNpc(far.id);
        giver(-3, at(START, 400, 0), 'GoldQuestion');
        atMs(200);
        expect(shown()).toBe(''); // a gold ? is a hand-in, not a quest to take
        giver(-4, at(START, 400, 0));
        atMs(400);
        expect(shown()).toBe('quest_giver_near');
        state.quest.setDialogue({ npcId: -4, npcName: 'Hale', offerable: [], active: [] });
        expect(shown()).toBe(''); // talking to him is what it teaches
    });

    it('the quest-giver hint waits for the first walk', () => {
        giver(-4, at(START, 100, 0));
        settle();
        expect(shown()).toBe('first_move');
        atMs(ttlOf(row('first_move')) * 1000);
        atMs(ttlOf(row('first_move')) * 1000 + GAP_MS);
        expect(shown()).toBe('quest_giver_near');
    });
});

describe('the NPC windows', () => {
    it('every station window has a test here', () => {
        expect(state.stations().map((s) => s.kind)).toEqual(['shop', 'craft']); // a new station needs its own line below
    });

    for (const [kind, data] of [['shop', { merchantId: -7, npcName: 'Trader', gold: 5, items: [] }], ['craft', { npcId: -7, npcName: 'Smith', recipes: [] }]]) {
        it(`the ${kind} window drives its hint open and close`, () => {
            const station = state[kind];
            const hint = `${kind}_opened`;
            expect(hintIds()).toContain(hint);
            afterFirstMove();
            settle();
            station.clear();
            expect(state.hints.isSeen(hint), 'a close that was never an open teaches nothing').toBe(false);
            station.setData(data);
            atMs(200);
            expect(shown(), 'opening shows its hint').toBe(hint);
            station.clear();
            expect(shown(), 'closing dismisses it').toBe('');
            expect(state.hints.isSeen(hint), 'and counts it as learned').toBe(true);
        });
    }
});

describe('the bag', () => {
    it('gear in the bag shows the equip hint until it is worn', () => {
        afterFirstMove();
        const sword = { objectId: 4, templateId: 5, name: 'Sword', equipSlot: 'Weapon', slot: '', count: 1 };
        state.inventory.setAll([sword], {});
        settle();
        expect(shown()).toBe('equipable_in_bag');
        state.inventory.setAll([{ ...sword, slot: 'Weapon' }], {});
        expect(shown()).toBe('');
    });

    it('a usable item in the bag shows the use hint until it is used', () => {
        afterFirstMove();
        state.inventory.setAll([POTION], {});
        settle();
        expect(shown()).toBe('usable_in_bag');
        state.inventory.noteUsed('Health Potion', 'potion', 15000, 0); // ItemUsed
        expect(shown()).toBe('');
        expect(state.hints.isSeen('usable_in_bag')).toBe(true);
    });

    it('using an item before the hint comes up counts as learned', () => {
        afterFirstMove();
        settle();
        state.inventory.noteUsed('Health Potion', 'potion', 15000, 0);
        state.inventory.setAll([POTION], {});
        atMs(200);
        expect(shown()).toBe(''); // never shown
        expect(state.hints.isSeen('usable_in_bag')).toBe(true);
    });

    it('an item without a use dict, or an equipped one, shows no use hint', () => {
        afterFirstMove();
        state.inventory.setAll([{ objectId: 3, name: 'Log', count: 1, slot: '' }, { ...POTION, slot: 'Weapon' }], {});
        settle();
        expect(shown()).toBe('');
    });
});

describe('low health', () => {
    it('comes first, and only while alive', () => {
        state.selfPlayer.hp = 20;
        state.selfPlayer.maxHp = 100;
        settle();
        expect(shown()).toBe('hp_low'); // ahead of the walk hint

        state.beginSession(1);
        state.selfPlayer.stopAt(START);
        state.selfPlayer.hp = 0;
        settle();
        expect(shown()).toBe('first_move'); // dead is not low
    });
});

describe('the veteran rule and the switch', () => {
    it('a character past the tutorial with no record sees nothing', () => {
        state.selfPlayer.level = 3;
        settle();
        expect(shown()).toBe('');
        expect(state.hints.seenIds().length).toBe(HINT_ROWS.length); // everything marked seen
        expect(state.hints.hasRecord).toBe(true);
        expect(saves).toBeGreaterThan(0); // and saved, so the judging happens once
        atMs(ttlOf(row('first_move')) * 1000 + 5 * GAP_MS);
        expect(shown()).toBe('');
    });

    it('a completed quest makes a veteran too', () => {
        state.quest.setLog({ quests: [{ questId: 1, name: 'A', state: 'Completed' }] });
        settle();
        expect(shown()).toBe('');
        expect(state.hints.isSeen('first_move')).toBe(true);
    });

    it('a new level-1 character gets a record and the hints', () => {
        expect(state.hints.hasRecord).toBe(false);
        settle();
        expect(state.hints.hasRecord).toBe(true);
        expect(shown()).toBe('first_move');
    });

    it('a character with a record is never judged a veteran', () => {
        state.hints.applyDict({ seen: [], off: false });
        state.selfPlayer.level = 9;
        settle();
        expect(shown()).toBe('first_move');
    });

    it('a veteran who walks in the first seconds is still judged a veteran', () => {
        state.selfPlayer.level = 5;
        director.tick(t);
        state.selfPlayer.setMove(START, at(START, 300, 0), t, t + 2000);
        t += 500;
        director.tick(t); // the walk is learned, which makes a record - but only after the judging
        t += SETTLE_MS;
        director.tick(t);
        expect(state.hints.seenIds().length).toBe(HINT_ROWS.length);
    });

    it('hints switched off never show', () => {
        state.hints.applyDict({ seen: [], off: true });
        settle();
        expect(shown()).toBe('');
        atMs(60000);
        expect(shown()).toBe('');
    });

    it('switching hints off clears the line, and reset lets them come back', () => {
        settle();
        expect(shown()).toBe('first_move');
        state.hints.setEnabled(false);
        expect(shown()).toBe('');
        atMs(1000);
        expect(shown()).toBe('');
        state.hints.setEnabled(true);
        state.hints.resetSeen();
        atMs(2000);
        expect(shown()).toBe('first_move'); // reset: the same hint is allowed again
    });

    it('entering the world again starts the wait over', () => {
        settle();
        expect(shown()).toBe('first_move');
        state.beginSession(2);
        expect(shown()).toBe('');
        state.selfPlayer.stopAt(START);
        director.tick(t);
        expect(shown()).toBe(''); // settling again
        t += SETTLE_MS;
        director.tick(t);
        expect(shown()).toBe('first_move');
    });

    it('a hint stays used up across a reload of the page: the record comes back from storage', () => {
        const store = {};
        const storage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
        state = new GameState({ storage });
        director.dispose();
        director = new HintDirector({ state, clock });
        state.beginSession(1);
        state.selfPlayer.stopAt(START);
        settle();
        expect(shown()).toBe('first_move');

        // "reload": a new game object over the same storage
        director.dispose();
        state = new GameState({ storage });
        director = new HintDirector({ state, clock });
        state.beginSession(1);
        state.selfPlayer.stopAt(START);
        settle();
        expect(shown()).toBe('');
        expect(state.hints.isSeen('first_move')).toBe(true);
    });
});

describe('the controllers tick it', () => {
    it('createControllers drives the director at 5 Hz from update(), with no timer of its own', () => {
        const st = new GameState();
        const serverClock = { t: 500000, now() { return this.t; } };
        const commands = { send() {}, stopMove() {}, moveRequest() {} };
        const c = createControllers({ state: st, commands, clock: serverClock });
        st.beginSession(1);
        st.selfPlayer.stopAt(START);
        const frame = (dt) => { serverClock.t += dt; c.update(dt, serverClock.t); };
        for (let i = 0; i < 20; i++) frame(AUTOPILOT_TICK_MS / 2); // 2 s: still settling
        expect(st.hints.showing()).toBe('');
        for (let i = 0; i < 14; i++) frame(AUTOPILOT_TICK_MS / 2); // past the 3 s settle
        expect(st.hints.showing()).toBe('first_move');
        expect(c.hints).toBeInstanceOf(HintDirector);
        c.dispose();
    });
});
