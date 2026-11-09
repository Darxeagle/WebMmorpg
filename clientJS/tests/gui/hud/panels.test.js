import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Emitter } from '../../../src/core/emitter.js';
import { createTargetFrame } from '../../../src/gui/hud/targetFrame.js';
import { createQuestTracker } from '../../../src/gui/hud/questTracker.js';
import { createTopBar } from '../../../src/gui/hud/topBar.js';
import { createControlsPanel, createGuestNag } from '../../../src/gui/hud/controlsPanel.js';
import { NpcModel } from '../../../src/model/npcModel.js';
import { AutoMode } from '../../../src/model/controlSettings.js';
import { Status } from '../../../src/model/autopilotState.js';
import { makeHudEnv } from './hudEnv.js';

let env;
beforeEach(() => { env = makeHudEnv(); });
afterEach(() => env.dispose());

/** Presses a Button the way the router does: pointer down, then the tap on release. */
function tap(button, e = { id: 1, type: 'touch', button: 0 }) {
    button.onPointerDown(e);
    button.onPointerUp(e);
    button.onTap(e);
}

function addNpc(over = {}) {
    const n = new NpcModel(-5, 'Old Keltir');
    Object.assign(n, { kind: 'Monster', hp: 60, maxHp: 80, level: 4, description: 'A mangy beast.' }, over);
    env.state.world.addNpc(n);
    return n;
}

describe('target frame', () => {
    it('is hidden without a target and shows name, level, hp and the (i) icon for an NPC', () => {
        const t = createTargetFrame({ state: env.state, clock: env.clock });
        env.state.beginSession(1);
        expect(t.widget.visible).toBe(false);
        addNpc();
        env.state.targeting.setTarget(-5, false, false);
        expect(t.widget.visible).toBe(true);
        expect(t.name.text).toBe('Old Keltir');
        expect(t.level.text).toBe('Lv 4');
        expect(t.hp.label.text).toBe('60/80');
        expect(t.info.visible).toBe(true);
        expect(t.info.tooltip()).toEqual({ name: 'Old Keltir', lines: ['A mangy beast.'] });
        expect(t.mp.visible).toBe(false); // mana is owner-only
        env.state.targeting.clearTarget();
        expect(t.widget.visible).toBe(false);
    });

    it('follows the entity: hp changes, no info icon without a description, mana for the local player', () => {
        const t = createTargetFrame({ state: env.state, clock: env.clock });
        env.state.beginSession(1);
        const npc = addNpc({ description: '' });
        env.state.targeting.setTarget(-5, false, false);
        expect(t.info.visible).toBe(false);
        npc.hp = 20;
        npc.emit('changed');
        expect(t.hp.label.text).toBe('20/80');
        env.state.selfPlayer.setMana(10, 40);
        env.state.targeting.setTarget(env.state.selfPlayer.id, false, false);
        expect(t.mp.visible).toBe(true);
        expect(t.mp.label.text).toBe('10/40');
    });

    it('shows the target actor\'s buffs in its compact row and stops following the old entity', () => {
        const t = createTargetFrame({ state: env.state, clock: env.clock });
        env.state.beginSession(1);
        const npc = addNpc();
        env.state.targeting.setTarget(-5, false, false);
        const now = env.clock.now();
        env.state.world.buffsFor(-5).apply('frost_root', 1, now, now + 5000, 'Root');
        expect(t.buffs.chips.filter((c) => c.visible).map((c) => c.nameLabel.text)).toEqual(['Rooted']);
        env.state.targeting.clearTarget();
        expect(t.buffs.widget.visible).toBe(false);
        npc.hp = 1;
        npc.emit('changed'); // no longer bound
        expect(t.hp.label.text).toBe('60/80');
    });
});

describe('quest tracker', () => {
    const quest = (id, name, state, progress = 0, target = 3) => ({ questId: id, name, state, progress, target, objectiveKind: 'Kill', objectiveTargetName: 'Keltir' });

    it('lists the Active quests only, as name + "Kill: Keltir (1/3)", and follows the log', () => {
        const tr = createQuestTracker({ state: env.state });
        expect(tr.widget.visible).toBe(false);
        env.state.quest.setLog({ quests: [quest(1, 'Keltir Hunt', 'Active', 1), quest(2, 'Done', 'Completed'), quest(3, 'Second', 'Active', 0, 5)] });
        const shown = tr.entries.filter((e) => e.panel.visible);
        expect(shown.map((e) => e.qname.text)).toEqual(['Keltir Hunt', 'Second']);
        expect(shown.map((e) => e.qobj.text)).toEqual(['Kill: Keltir (1/3)', 'Kill: Keltir (0/5)']);
        expect(tr.widget.visible).toBe(true);
        env.state.quest.setLog({ quests: [quest(1, 'Keltir Hunt', 'Active', 2)] });
        expect(tr.entries.filter((e) => e.panel.visible)).toHaveLength(1);
        expect(tr.entries[0].qobj.text).toBe('Kill: Keltir (2/3)');
        env.state.quest.clearLog();
        expect(tr.widget.visible).toBe(false);
    });

    it('takes no pointer (a tap on it reaches the world, as in the DOM)', () => {
        const tr = createQuestTracker({ state: env.state });
        env.state.quest.setLog({ quests: [quest(1, 'Keltir Hunt', 'Active', 1)] });
        env.gui.layers.hud.add(tr.widget);
        env.frame();
        const e = tr.entries[0].panel;
        expect(env.gui.root.pick(e.globalPos({}).x + 5, e.globalPos({}).y + 5)).toBe(null);
    });
});

describe('top bar', () => {
    function make(state = env.state) {
        const events = new Emitter();
        const log = [];
        for (const n of ['openWindow', 'logout', 'switch_character']) events.on(n, (...a) => log.push([n, ...a]));
        let hitWidget = null;
        const docListeners = [];
        const doc = { addEventListener: (t, fn, cap) => docListeners.push({ t, fn, cap }), removeEventListener() {} };
        const bar = createTopBar({ state, events, hit: () => hitWidget, doc });
        env.gui.layers.hud.add(bar.widget, bar.menu);
        env.frame();
        return { bar, log, setHit: (w) => { hitWidget = w; }, docListeners };
    }

    it('shows the gold of the local player and follows changes', () => {
        const { bar } = make();
        expect(bar.goldLabel.text).toBe('\u{1F4B0} 0');
        env.state.beginSession(1);
        env.state.selfPlayer.setGold(1250);
        expect(bar.goldLabel.text).toBe('\u{1F4B0} 1250');
    });

    it('the inventory and quest log buttons emit openWindow', () => {
        const { bar, log } = make();
        tap(bar.buttons.inventory);
        tap(bar.buttons.quests);
        expect(log).toEqual([['openWindow', 'inventory'], ['openWindow', 'quests']]);
    });

    it('the menu button toggles the dropdown; each entry closes it and emits its intent', () => {
        const { bar, log } = make();
        env.state.beginSession(1);
        expect(bar.isMenuOpen()).toBe(false);
        tap(bar.buttons.menu);
        expect(bar.isMenuOpen()).toBe(true);
        tap(bar.buttons.settings);
        expect(bar.isMenuOpen()).toBe(false);
        tap(bar.buttons.menu);
        tap(bar.buttons.switchCharacter);
        tap(bar.buttons.menu);
        tap(bar.buttons.logout);
        expect(log).toEqual([['openWindow', 'settings'], ['switch_character'], ['logout']]);
        expect(bar.isMenuOpen()).toBe(false);
        tap(bar.buttons.menu);
        tap(bar.buttons.menu);
        expect(bar.isMenuOpen()).toBe(false);
    });

    it('the menu has a Journal entry that closes the menu and emits openWindow journal', () => {
        const { bar, log } = make();
        env.state.beginSession(1);
        expect(bar.buttons.journal.label.text.length).toBeGreaterThan(0);
        tap(bar.buttons.menu);
        tap(bar.buttons.journal);
        expect(bar.isMenuOpen()).toBe(false);
        expect(log).toEqual([['openWindow', 'journal']]);
    });

    it('Log Out is absent for guests and Telegram users', () => {
        const { bar } = make();
        env.state.beginSession(1);
        expect(bar.buttons.logout.visible).toBe(true);
        env.state.isGuest = true;
        env.state.beginSession(2);
        expect(bar.buttons.logout.visible).toBe(false);
        env.state.isGuest = false;
        env.state.isTelegram = true;
        env.state.beginSession(3);
        expect(bar.buttons.logout.visible).toBe(false);
    });

    it('a press outside the menu closes it; a press on the menu or its button does not', () => {
        const { bar, setHit, docListeners } = make();
        expect(docListeners).toHaveLength(1);
        expect(docListeners[0]).toMatchObject({ t: 'pointerdown', cap: true });
        tap(bar.buttons.menu);
        setHit(bar.buttons.settings); // inside the dropdown
        bar.onDocDown({});
        expect(bar.isMenuOpen()).toBe(true);
        setHit(bar.buttons.menu);
        bar.onDocDown({});
        expect(bar.isMenuOpen()).toBe(true);
        setHit(null); // the world
        bar.onDocDown({});
        expect(bar.isMenuOpen()).toBe(false);
    });

    it('icon buttons are never narrower than the touch target', () => {
        const { bar } = make();
        expect(bar.buttons.menu.w).toBeGreaterThanOrEqual(40);
        env.dispose();
        env = makeHudEnv({ scale: 0.5 });
        const { bar: small } = make();
        expect(small.buttons.menu.w).toBeGreaterThanOrEqual(40); // landscape: the same UI size at any scale (the layout is only scaled)
    });
});

describe('controls panel', () => {
    it('shows both auto buttons in either scheme, the mouse one included', () => {
        const c = env.state.controls;
        const p = createControlsPanel({ controls: c });
        expect(p.widget.visible).toBe(true); // mouse scheme, mode off
        expect([...p.buttons.values()].map((b) => b.visible)).toEqual([true, true]);
        c.setScheme('joystick');
        expect(p.widget.visible).toBe(true);
        expect([...p.buttons.values()].map((b) => b.visible)).toEqual([true, true]);
    });

    it('acts at pointer DOWN as a radio group (pressing the lit one turns it off) and mirrors the model', () => {
        const c = env.state.controls;
        c.setScheme('joystick');
        const p = createControlsPanel({ controls: c });
        const attack = p.buttons.get(AutoMode.ATTACK);
        const battle = p.buttons.get(AutoMode.BATTLE);
        attack.onPointerDown({ id: 1, type: 'touch', button: 0 });
        expect(c.autoMode).toBe(AutoMode.ATTACK);
        expect(attack.lit).toBe(true);
        expect(battle.lit).toBe(false);
        battle.onPointerDown({ id: 2, type: 'touch', button: 0 }); // a second finger while the first still holds
        expect(c.autoMode).toBe(AutoMode.BATTLE);
        expect(attack.lit).toBe(false);
        expect(battle.lit).toBe(true);
        battle.onPointerDown({ id: 2, type: 'touch', button: 0 });
        expect(c.autoMode).toBe(AutoMode.OFF);
        expect(battle.lit).toBe(false);
        c.setAutoMode(AutoMode.ATTACK); // the Settings window moves it: the button follows
        expect(attack.lit).toBe(true);
        attack.onPointerDown({ id: 3, type: 'mouse', button: 2 }); // right click: nothing
        expect(c.autoMode).toBe(AutoMode.ATTACK);
    });

    it('the release does not toggle a second time', () => {
        const c = env.state.controls;
        c.setScheme('joystick');
        const p = createControlsPanel({ controls: c });
        tap(p.buttons.get(AutoMode.ATTACK));
        expect(c.autoMode).toBe(AutoMode.ATTACK);
    });
});

describe('guest nag', () => {
    it('shows only for a guest, as a tracker-looking row whose tap emits link_account', () => {
        const events = new Emitter();
        const got = [];
        events.on('link_account', () => got.push('link'));
        let changes = 0;
        const n = createGuestNag({ state: env.state, events, onChange: () => { changes++; } });
        expect(n.widget.visible).toBe(false);
        env.state.isGuest = true;
        env.state.beginSession(1);
        expect(n.widget.visible).toBe(true);
        expect(n.label.text).toBe('Log in to save your progress');
        n.widget.onTap();
        expect(got).toEqual(['link']);
        env.state.isGuest = false;
        env.state.beginSession(2);
        expect(n.widget.visible).toBe(false);
        expect(changes).toBe(2); // the tracker is told when the row appears and when it goes
    });
});

describe('Button minW / minH (toolkit extension used by the top bar)', () => {
    it('raises the floor of an auto-sized button and follows setMinSize', async () => {
        const { Button } = await import('../../../src/gui/render/button.js');
        const b = new Button({ text: 'X', minW: 90 });
        expect(b.w).toBe(90);
        const wide = new Button({ text: 'a long caption here', minW: 30 });
        expect(wide.w).toBe(19 * 6 + 28); // the label wins over a small floor
        b.setMinSize(120);
        b.onMeasure();
        expect(b.w).toBe(120);
        const fixed = new Button({ text: 'X', w: 50, h: 44, minW: 90 });
        expect(fixed.w).toBe(50); // a fixed size ignores the floor
    });
});
