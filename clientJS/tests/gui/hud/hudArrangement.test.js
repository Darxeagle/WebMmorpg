// The ONE HUD arrangement in its four variants (owner's spec 2026-11-08): the mobile upright design is the reference; the window's orientation
// (gui.portrait) and the device (mobile / PC) pick the variant. Upright is covered in depth by portraitHud.test.js; here the matrix.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { createHudGui } from '../../../src/gui/hud/index.js';
import { Chat } from '../../../src/gui/hud/chat.js';
import { NpcModel } from '../../../src/model/npcModel.js';
import { AutoMode } from '../../../src/model/controlSettings.js';
import { guiScaleFor } from '../../../src/core/uiScale.js';
import { setMeasureOverride } from '../../../src/gui/keyboard/textMeasure.js';
import { makeHudEnv } from './hudEnv.js';

const SKILLS = Array.from({ length: 6 }, (_, i) => ({ templateId: i + 1, name: `S${i + 1}`, manaCost: 5, cooldownMs: 2000, range: 100, class: 'Skill', tooltipLines: [] }));
const HEADER = { top: 28, height: 34, left: 90, right: 90 };
const TG_SAFE = { left: 0, top: 62, right: 0, bottom: 0 };

let env;
let hud;
let chat;
beforeEach(() => setMeasureOverride((text) => Array.from(text).length * 6));
afterEach(() => { env.dispose(); setMeasureOverride(null); });

function build({ w, h, mobile, header = false, joystick = false, guest = false } = {}) {
    env = makeHudEnv({ w, h, scale: guiScaleFor(w, h), tgSafe: header ? TG_SAFE : null, tgHeader: header ? HEADER : null });
    env.state.beginSession(1);
    env.state.hotbar.setCatalog(SKILLS);
    env.state.isGuest = guest;
    if (joystick) env.state.controls.setScheme('joystick');
    hud = createHudGui({ gui: env.gui, state: env.state, renderer: env.renderer, clock: env.clock, mobile });
    chat = new Chat({ state: env.state, commands: { sendChatMessage() {} }, doc: null, slotted: true });
    hud.slots.chat.add(chat);
    chat.onCompose = (on) => hud.mounts.setComposing(on);
    hud.setActive(true);
    env.frame();
    env.frame();
}

const real = (px) => px / env.gui.uiScale; // real CSS px (Telegram's own buttons) -> UI px
const right = (w) => w.x + w.w;
const bottom = (w) => w.y + w.h;
const gpos = (w) => w.globalPos({});

describe('the target frame hangs right under the player pill, in every layout', () => {
    const cases = [
        ['upright phone with Telegram header', { w: 390, h: 844, mobile: true, header: true }],
        ['upright phone, no header', { w: 390, h: 844, mobile: true }],
        ['upright PC window', { w: 600, h: 900, mobile: false }],
        ['landscape phone with header', { w: 844, h: 390, mobile: true, header: true }],
        ['landscape PC window', { w: 1600, h: 900, mobile: false }],
    ];
    for (const [name, o] of cases) {
        it(name, () => {
            build(o);
            const npc = new NpcModel(-5, 'Constable Hale');
            Object.assign(npc, { kind: 'Npc', hp: 100, maxHp: 100, level: 1 });
            env.state.world.addNpc(npc);
            env.state.targeting.setTarget(-5, false, false);
            env.frame();
            env.frame();
            const pill = hud.parts.status.pill;
            const tf = hud.parts.target.widget;
            expect(tf.visible).toBe(true);
            expect(tf.x).toBeCloseTo(pill.x, 1);
            expect(tf.w).toBeCloseTo(pill.w, 1);
            expect(tf.y).toBeGreaterThanOrEqual(bottom(pill));
            expect(tf.y - bottom(pill)).toBeLessThanOrEqual(6); // right under it: no other piece between
            const lt = hud.parts.layout.parts.leftTop;
            expect(lt.y).toBeGreaterThanOrEqual(bottom(tf)); // the left column goes below the target
        });
    }
});

describe('device', () => {
    it('hud.mobile follows the option, then ?phone, then the detection (a PC in the test environment)', () => {
        build({ w: 800, h: 600, mobile: true });
        expect(hud.mobile).toBe(true);
        env.dispose();
        env = makeHudEnv({ w: 800, h: 600 });
        env.state.beginSession(1);
        expect(createHudGui({ gui: env.gui, state: env.state, renderer: env.renderer, clock: env.clock }).mobile).toBe(false);
        env.dispose();
        env = makeHudEnv({ w: 800, h: 600 });
        env.state.beginSession(1);
        expect(createHudGui({ gui: env.gui, state: env.state, renderer: env.renderer, clock: env.clock, query: { phone: '1' } }).mobile).toBe(true);
    });
});

describe('landscape, mobile (Telegram header present)', () => {
    beforeEach(() => build({ w: 844, h: 390, mobile: true, header: true, joystick: true, guest: true }));

    it('the pill is at the left after Telegram\'s Close button, the menu row at the right before its menu button', () => {
        const pill = hud.parts.status.pill;
        const rt = hud.parts.layout.parts.rightTop;
        expect(pill.x).toBeCloseTo(real(HEADER.left) + 6, 1);
        expect(right(rt)).toBeCloseTo(env.gui.size.uiW - real(HEADER.right) - 6, 1);
        expect(right(pill)).toBeLessThan(rt.x);
        expect(hud.parts.topBar.widget.dir).toBe('row');
        expect(pill.y).toBeCloseTo(rt.y, 1); // the top edges of the pill and the menu buttons line up (the pill is not centred on the row)
    });

    it('the menu row holds Auto-attack, Auto-battle, Quests, Bag and More, with More the rightmost', () => {
        const { topBar, controlsPanel } = hud.parts;
        const order = [controlsPanel.widget, topBar.buttons.quests, topBar.buttons.inventory, topBar.buttons.menu];
        expect(topBar.widget.children.filter((c) => order.includes(c))).toEqual(order);
        for (let i = 1; i < order.length; i++) expect(gpos(order[i]).x).toBeGreaterThan(gpos(order[i - 1]).x);
        expect(controlsPanel.widget.parent).toBe(topBar.widget);
        expect(controlsPanel.widget.dir).toBe('row');
        expect(topBar.buttons.menu.label.text).toBe('More');
    });

    it('More opens the dropdown under the row, right-aligned to it', () => {
        const { topBar, layout } = hud.parts;
        const b = topBar.buttons.menu;
        b.onPointerDown({ id: 1, type: 'touch', button: 0 });
        b.onTap({ id: 1, type: 'touch', button: 0 });
        env.frame();
        const rt = layout.parts.rightTop;
        expect(topBar.menu.visible).toBe(true);
        expect(topBar.menu.y).toBeGreaterThanOrEqual(bottom(rt));
        expect(right(topBar.menu)).toBeCloseTo(right(rt), 1);
    });

    it('the skills are a column at the bottom right under the menu row; the stick is left of it', () => {
        const hb = hud.parts.hotbar.widget;
        const stick = hud.slots.stick;
        expect(hb.dir).toBe('column');
        expect(right(hb)).toBeCloseTo(env.gui.size.uiW - 8, 1);
        expect(bottom(hb)).toBeCloseTo(env.gui.size.uiH - 8, 1);
        expect(hb.y).toBeGreaterThanOrEqual(bottom(hud.parts.layout.parts.rightTop) - 0.01);
        expect(stick.visible).toBe(true);
        expect(right(stick)).toBeLessThanOrEqual(hb.x);
        expect(bottom(stick)).toBeCloseTo(env.gui.size.uiH - 8, 1);
    });

    it('the chat is a corner column: the bar at the bottom left, the feed above it', () => {
        const bar = chat.input;
        expect(bar.x).toBeCloseTo(8, 1);
        expect(bar.w).toBeLessThanOrEqual(280 + 0.01);
        expect(bar.w).toBeLessThan(env.gui.size.uiW / 2);
        expect(bottom(bar)).toBeCloseTo(env.gui.size.uiH - 8, 1);
        expect(chat.visible).toBe(true);
        expect(chat.mode).toBe('full'); // a short window no longer hides it
        expect(chat.input.styles.idle).toBe('pillField');
        expect(bottom(chat.feed)).toBeLessThanOrEqual(bar.y + 0.01);
        expect(chat.feed.x).toBeCloseTo(8, 1);
    });

    it('the left column (buffs, tracker) starts below the player pill', () => {
        const { layout } = hud.parts;
        const lt = layout.parts.leftTop;
        env.state.quest.setLog({ quests: [{ questId: 1, name: 'Q', state: 'Active', progress: 0, target: 1 }] });
        env.frame();
        expect(hud.parts.tracker.widget.parent).toBe(lt);
        expect(hud.parts.nag.widget.parent).toBe(hud.parts.tracker.widget); // the guest's log-in is a row of the tracker
        expect(lt.x).toBeCloseTo(8, 1);
        expect(lt.y).toBeGreaterThanOrEqual(bottom(hud.parts.status.pill));
        expect(hud.parts.tracker.width()).toBeLessThanOrEqual(230);
    });

    it('the onboarding hint is centred on the screen right under the character, and the left column does not move for it', () => {
        const lt = hud.parts.layout.parts.leftTop;
        const before = lt.y;
        env.state.hints.showHint('first_move', 'Идите джойстиком слева внизу или клавишами WASD.');
        env.frame();
        env.frame();
        const hint = hud.parts.hint.widget;
        expect(hint.visible).toBe(true);
        expect(hint.x + hint.w / 2).toBeCloseTo(env.gui.size.uiW / 2, 1);
        expect(hint.y).toBeGreaterThan(env.gui.size.uiH / 2); // below the hero, who stands at the centre
        expect(hint.y).toBeLessThan(env.gui.size.uiH / 2 + 75);
        expect(lt.y).toBe(before);
    });

    it('the toasts stack above the bottom centre, not above the hint', () => {
        const hb = hud.parts.hotbar.widget;
        env.gui.toast('x');
        env.frame();
        const t = env.gui.toasts.toasts.find((x) => x.visible);
        expect(bottom(t)).toBeLessThanOrEqual(env.gui.size.uiH);
        expect(t.y).toBeGreaterThan(hb.y - 1);
    });
});

describe('landscape, PC', () => {
    beforeEach(() => build({ w: 1600, h: 900, mobile: false }));

    it('no Telegram header: the pill is at the top left, the menu row at the top right, both 8 px in', () => {
        const pill = hud.parts.status.pill;
        const rt = hud.parts.layout.parts.rightTop;
        expect(pill.x).toBeCloseTo(8, 1);
        expect(right(rt)).toBeCloseTo(env.gui.size.uiW - 8, 1);
        expect(hud.parts.topBar.widget.dir).toBe('row');
        expect(pill.y).toBeGreaterThanOrEqual(8 - 0.01);
    });

    it('the skills are a ROW at the bottom, right of the chat column, centred on the screen; no stick', () => {
        const hb = hud.parts.hotbar.widget;
        const bar = chat.input;
        expect(hb.dir).toBe('row');
        expect(hud.slots.stick.visible).toBe(false);
        expect(hb.x).toBeGreaterThanOrEqual(right(bar));
        expect(bottom(hb)).toBeCloseTo(env.gui.size.uiH - 8, 1);
        expect(hb.x + hb.w / 2).toBeCloseTo(env.gui.size.uiW / 2, 0);
        const slots = hud.parts.hotbar.entries.map((e) => e.slot);
        expect(new Set(slots.map((s) => s.y)).size).toBe(1); // one row
    });

    it('the Auto buttons are in the menu row in the mouse scheme too', () => {
        const { controlsPanel, topBar } = hud.parts;
        env.frame();
        expect(controlsPanel.widget.visible).toBe(true);
        expect(controlsPanel.widget.parent).toBe(topBar.widget);
    });
});

describe('upright, PC', () => {
    beforeEach(() => build({ w: 390, h: 844, mobile: false }));

    it('the skills are a row above the full-width chat bar; the menu is still the column', () => {
        const hb = hud.parts.hotbar.widget;
        const bar = chat.input;
        expect(hb.dir).toBe('row');
        expect(hud.parts.topBar.widget.dir).toBe('column');
        expect(hb.x).toBeCloseTo(8, 1);
        expect(hb.w).toBeCloseTo(env.gui.size.uiW - 16, 1);
        expect(bottom(hb)).toBeLessThanOrEqual(bar.y + 0.01);
        expect(bar.w).toBeCloseTo(env.gui.size.uiW - 16, 1);
    });

    it('with the joystick scheme chosen anyway, the stick is centred above the skills row', () => {
        env.state.controls.setScheme('joystick');
        env.frame();
        const stick = hud.slots.stick;
        expect(stick.x + stick.w / 2).toBeCloseTo(env.gui.size.uiW / 2, 1);
        expect(bottom(stick)).toBeLessThanOrEqual(hud.parts.hotbar.widget.y + 0.01);
    });
});
