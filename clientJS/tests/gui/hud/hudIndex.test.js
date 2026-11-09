import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Emitter } from '../../../src/core/emitter.js';
import { createHudGui, STICK_SIZE } from '../../../src/gui/hud/index.js';
import { FLASH_MS } from '../../../src/gui/hud/hotbar.js';
import { AutoMode } from '../../../src/model/controlSettings.js';
import { uiScaleFor, guiScaleFor } from '../../../src/core/uiScale.js';
import { makeHudEnv } from './hudEnv.js';

const SKILLS = Array.from({ length: 10 }, (_, i) => ({ templateId: i + 1, name: `S${i + 1}`, manaCost: 5, cooldownMs: 2000, range: 100, class: 'Skill', tooltipLines: [] }));

const M = 8; // the HUD margin, UI px
let env;
beforeEach(() => { env = makeHudEnv({ w: 800, h: 800 }); });
afterEach(() => env.dispose());

function make(o = {}) {
    env.state.beginSession(1);
    env.state.hotbar.setCatalog(SKILLS);
    const hud = createHudGui({ gui: env.gui, state: env.state, renderer: env.renderer, clock: env.clock, ...o });
    hud.setActive(true);
    env.frame();
    env.frame();
    return hud;
}

describe('createHudGui API', () => {
    it('exposes events, onSkill, slots, mounts and the pieces', () => {
        const hud = make();
        expect(hud.events).toBeInstanceOf(Emitter);
        expect(hud.onSkill).toBe(null);
        expect(Object.keys(hud.slots).sort()).toEqual(['chat', 'stick']);
        for (const k of ['chat', 'stick', 'topBar', 'questTracker', 'hotbar']) expect(hud.mounts[k]).toBeTruthy();
        for (const k of ['setComposing', 'relayout']) expect(typeof hud.mounts[k]).toBe('function');
        for (const k of ['setActive', 'setArmedSkill', 'flash', 'showNotice', 'dispose']) expect(typeof hud[k]).toBe('function');
        expect(typeof hud.mobile).toBe('boolean');
        expect(hud.fps).toBeTruthy();
        expect(hud.banner).toBeTruthy();
    });

    it('a hotbar press calls hud.onSkill (settable) with the template id and the force flag', () => {
        const hud = make();
        const calls = [];
        hud.onSkill = (id, force) => calls.push([id, force]);
        hud.parts.hotbar.slotFor(4).onPointerDown({ type: 'touch', button: 0, ctrl: false, shift: true });
        expect(calls).toEqual([[4, true]]);
    });

    it('with controllers it presses through controllers.hotbar and lights the armed slot on aim_changed', () => {
        const hotbar = new Emitter();
        const pressed = [];
        hotbar.press = (id, force) => pressed.push([id, force]);
        hotbar.pendingSkill = null;
        const hud = make({ controllers: { hotbar } });
        hud.parts.hotbar.slotFor(2).onPointerDown({ type: 'touch', button: 0 });
        expect(pressed).toEqual([[2, false]]);
        hotbar.pendingSkill = { templateId: 6 };
        hotbar.emit('aim_changed');
        expect(hud.parts.hotbar.entries.filter((e) => e.slot._armed).map((e) => e.id)).toEqual([6]);
        hotbar.pendingSkill = null;
        hotbar.emit('aim_changed');
        expect(hud.parts.hotbar.entries.some((e) => e.slot._armed)).toBe(false);
        hud.setArmedSkill(3);
        expect(hud.parts.hotbar.slotFor(3)._armed).toBe(true);
    });

    it('forwards the top bar intents and the guest nag on hud.events', () => {
        env.state.isGuest = true;
        const hud = make();
        const got = [];
        for (const n of ['openWindow', 'logout', 'switch_character', 'link_account']) hud.events.on(n, (...a) => got.push([n, ...a]));
        const press = (b) => { b.onPointerDown({ id: 1, type: 'touch', button: 0 }); b.onPointerUp({ id: 1 }); b.onTap({ id: 1, type: 'touch', button: 0 }); };
        press(hud.parts.topBar.buttons.inventory);
        hud.parts.nag.widget.onTap({ id: 1, type: 'touch', button: 0 }); // the log-in row of the tracker
        expect(got).toEqual([['openWindow', 'inventory'], ['link_account']]);
    });
});

describe('steady state', () => {
    it('an idle HUD keeps only the hotbar poll on the update list (the fps counter is hidden without ?counter=1) and rasterises nothing per frame', () => {
        const hud = make();
        const flagged = [];
        const walk = (w) => { if (w._updating) flagged.push(w.name); w.children.forEach(walk); };
        walk(env.gui.root);
        expect(flagged.sort()).toEqual(['Hotbar']);
        const before = env.renderer.acquires;
        for (let i = 0; i < 60; i++) env.frame(16); // ~1 s: nothing is rasterised
        expect(env.renderer.acquires - before).toBe(0);
        expect(hud.isActive()).toBe(true);
    });
});

describe('visibility and feedback', () => {
    it('setActive(false) hides the whole HUD, takes no pointers, closes the menu and stops the hotbar poll', () => {
        const hud = make();
        hud.parts.topBar.buttons.menu.onPointerDown({ id: 1, type: 'touch', button: 0 });
        hud.parts.topBar.buttons.menu.onTap({ id: 1, type: 'touch', button: 0 });
        expect(hud.parts.topBar.isMenuOpen()).toBe(true);
        const slot = hud.parts.hotbar.slotFor(1);
        const g = slot.globalPos({});
        expect(env.gui.root.pick(g.x + 3, g.y + 3)).toBe(slot);
        hud.setActive(false);
        expect(hud.isActive()).toBe(false);
        expect(hud.parts.topBar.isMenuOpen()).toBe(false);
        expect(env.gui.root.pick(g.x + 3, g.y + 3)).toBe(null);
        expect(hud.fps.isVisible()).toBe(false);
        env.state.hotbar.startCooldown(1, env.clock.now(), 2000);
        env.frame(100);
        expect(slot.cooldownRemaining).toBe(0);
        hud.setActive(true);
        expect(slot.cooldownRemaining).toBeGreaterThan(0);
    });

    it('flash shows a toast above the hotbar for 1.5 s; the model flash event does too', () => {
        const hud = make();
        hud.flash('No target');
        const shown = () => env.gui.toasts.toasts.filter((t) => t.visible).map((t) => t.text);
        expect(shown()).toEqual(['No target']);
        env.state.hotbar.flash('Not enough mana');
        expect(shown()).toEqual(['No target', 'Not enough mana']);
        env.frame(FLASH_MS + 100);
        expect(shown()).toEqual([]);
        // The stack sits right above the hotbar.
        const hb = hud.parts.hotbar.widget;
        env.gui.toast('x');
        env.frame();
        const t = env.gui.toasts.toasts.find((x) => x.visible);
        expect(t.y + t.h).toBeLessThanOrEqual(hb.y);
    });

    it('showNotice puts the centred pill up and clears it', () => {
        const hud = make();
        hud.showNotice('Entering...');
        expect(env.gui.toasts.noticeBox.visible).toBe(true);
        expect(env.gui.toasts.noticeLabel.text).toBe('Entering...');
        hud.showNotice('');
        expect(env.gui.toasts.noticeBox.visible).toBe(false);
    });

    it('the banner follows the session reconnector', () => {
        const session = new Emitter();
        session.reconnector = new Emitter();
        session.clock = env.clock;
        const hud = make({ session });
        session.reconnector.emit('start');
        expect(hud.banner.isShown()).toBe(true);
        session.reconnector.emit('recovered', { reentered: true });
        expect(hud.banner.isShown()).toBe(false);
    });
});

describe('layout contract', () => {
    it('lays the pieces out by the one arrangement: pill top-left, menu row top-right, stick right above the skills row, the chat slot over the window', () => {
        const hud = make();
        env.state.controls.setScheme('joystick');
        env.frame();
        const { chat, stick } = hud.slots;
        const hb = hud.parts.hotbar.widget;
        expect(hud.mobile).toBe(false); // no window in the test environment: a PC
        expect(stick.visible).toBe(true);
        expect([stick.w, stick.h]).toEqual([STICK_SIZE, STICK_SIZE]);
        expect(stick.x + stick.w).toBeCloseTo(800 - M, 0); // a PC: right-aligned, above the skills row
        expect(stick.y + stick.h).toBeLessThanOrEqual(hb.y);
        expect(stick.y + stick.h).toBeGreaterThan(hb.y - 20);
        expect(hb.y + hb.h).toBeCloseTo(800 - M, 0);
        expect([chat.x, chat.y, chat.w, chat.h]).toEqual([0, 0, 800, 800]); // the chat inside is laid out by rects
        expect(chat.visible).toBe(true);
        const at = (w) => w.globalPos({});
        expect(at(hud.parts.status.pill).x).toBeCloseTo(M, 0);
        expect(at(hud.parts.topBar.widget).x + hud.parts.topBar.widget.w).toBeCloseTo(800 - M, 0);
        expect(at(hud.parts.topBar.widget).y).toBeGreaterThanOrEqual(M - 0.01);
    });

    it('the stick slot shows only in the joystick scheme', () => {
        const hud = make();
        expect(hud.slots.stick.visible).toBe(false);
        env.state.controls.setScheme('joystick');
        expect(hud.slots.stick.visible).toBe(true);
        env.state.controls.setScheme('mouse');
        expect(hud.slots.stick.visible).toBe(false);
    });

    it('the chat slot is never hidden, however short the window is', () => {
        env.dispose();
        env = makeHudEnv({ w: 812, h: 375, scale: uiScaleFor(812, 375) }); // a landscape phone: 420 UI px = short
        const phone = make();
        env.state.controls.setScheme('joystick');
        expect(phone.slots.chat.visible).toBe(true);
    });

    it('the menu (More) hangs under the menu row and is drawn above the left column', () => {
        const hud = make();
        env.state.quest.setLog({ quests: [{ questId: 1, name: 'Q', state: 'Active', progress: 0, target: 1 }] });
        const bar = hud.parts.topBar;
        const b = bar.buttons.menu;
        b.onPointerDown({ id: 1, type: 'touch', button: 0 });
        b.onTap({ id: 1, type: 'touch', button: 0 });
        env.frame();
        const menu = bar.menu;
        const rt = hud.parts.layout.parts.rightTop;
        expect(menu.visible).toBe(true);
        expect(menu.y).toBeGreaterThanOrEqual(rt.y + rt.h);
        expect(menu.x + menu.w).toBeCloseTo(rt.x + rt.w, 0);
        // Drawn after (above) the left column in the layout, so it is picked first where they overlap.
        const group = hud.parts.layout.parts.fade;
        expect(group.children.indexOf(menu)).toBeGreaterThan(group.children.indexOf(hud.parts.layout.parts.leftTop));
    });

    it('dispose removes everything and every subscription', () => {
        const hud = make();
        const layers = env.gui.layers;
        const before = layers.hud.children.length;
        hud.dispose();
        expect(layers.hud.children.length).toBe(before - 1);
        // Models still emit: nothing throws, nothing is left listening.
        env.state.selfPlayer.emit('changed');
        env.state.controls.setScheme('joystick');
        env.state.hotbar.setCatalog(SKILLS.slice(0, 3));
        env.state.quest.setLog({ quests: [] });
        env.state.controls.setAutoMode(AutoMode.ATTACK);
        env.frame();
    });
});
describe('the landscape arrangement stays on a landscape phone', () => {
    it('keeps the gold chip in the strip, the log-in row in the tracker, the Auto buttons in the menu row', () => {
        env.dispose();
        env = makeHudEnv({ w: 844, h: 390, scale: guiScaleFor(844, 390) });
        env.state.isGuest = true;
        const hud = make();
        const { topBar, nag } = hud.parts;
        expect(topBar.widget.children).toContain(topBar.goldChip);
        expect(nag.widget.parent).toBe(hud.parts.tracker.widget);
        expect(nag.widget.visible).toBe(true);
        expect(hud.parts.controlsPanel.widget.dir).toBe('row');
        expect(hud.parts.tracker.width()).toBe(230);
    });
});
