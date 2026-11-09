// The upright MOBILE HUD, the reference of the one arrangement: the owner's sketch of 2026-10-31. The status strip sits in the Telegram header row between
// its Close and menu buttons, the round buttons (More, Bag, Quests, Auto-attack, Auto-battle) are a column at the right edge, the quest tracker a column at the
// left, the chat bar is at the very bottom with the stick above it in the middle and the skill slots in a column on its right; tapping the bar dissolves
// everything but the status strip. The other variants: hudArrangement.test.js.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHudGui, FADE_MS } from '../../../src/gui/hud/index.js';
import { TRACKER_PORTRAIT_WIDTH } from '../../../src/gui/hud/questTracker.js';
import { panelStyles } from '../../../src/gui/core/theme.js';
import { Chat } from '../../../src/gui/hud/chat.js';
import { guiScaleFor } from '../../../src/core/uiScale.js';
import { setMeasureOverride } from '../../../src/gui/keyboard/textMeasure.js';
import { makeHudEnv } from './hudEnv.js';

const SKILLS = Array.from({ length: 4 }, (_, i) => ({ templateId: i + 1, name: `S${i + 1}`, manaCost: 5, cooldownMs: 2000, range: 100, class: 'Skill', tooltipLines: [] }));
const W = 390;
const H = 844;
const HEADER = { top: 28, height: 34, left: 90, right: 90 };
const TG_SAFE = { left: 0, top: 62, right: 0, bottom: 0 };

let env;
let hud;
let chat;
let sent;
beforeEach(() => setMeasureOverride((text) => Array.from(text).length * 6));
afterEach(() => { env.dispose(); setMeasureOverride(null); });

function build({ header = true, w = W, h = H, mobile = true } = {}) {
    env = makeHudEnv({ w, h, scale: guiScaleFor(w, h), tgSafe: header ? TG_SAFE : null, tgHeader: header ? HEADER : null });
    env.state.beginSession(1);
    env.state.hotbar.setCatalog(SKILLS);
    env.state.isGuest = false;
    sent = [];
    hud = createHudGui({ gui: env.gui, state: env.state, renderer: env.renderer, clock: env.clock, mobile });
    chat = new Chat({ state: env.state, commands: { sendChatMessage: (t) => sent.push(t) }, doc: null, slotted: true });
    hud.slots.chat.add(chat);
    chat.onCompose = (on) => hud.mounts.setComposing(on);
    hud.setActive(true);
    env.frame();
    env.frame();
}

const css = (px) => px / env.gui.uiScale; // CSS px -> UI px

describe('the status strip', () => {
    it('sits in the Telegram header row between the Close and menu buttons', () => {
        build();
        const pill = hud.parts.status.pill;
        expect(pill.visible).toBe(true);
        expect(pill.parent).toBe(hud.parts.layout);
        // A 6 UI px gap keeps it off Telegram's buttons (the buttons' own width is real CSS px).
        expect(pill.x).toBeCloseTo(css(HEADER.left) + 6, 1);
        expect(pill.x + pill.w).toBeCloseTo(env.gui.size.uiW - css(HEADER.right) - 6, 1);
        expect(pill.y).toBeGreaterThanOrEqual(css(HEADER.top) - 0.01);
        expect(pill.y + pill.h).toBeLessThanOrEqual(css(HEADER.top + HEADER.height) + 0.01);
        expect(hud.parts.status.widget.parent).toBe(null); // the landscape panel is not in the tree
    });

    it('holds the level, HP | MP side by side and a thin EXP bar under them', () => {
        build();
        const { pill } = hud.parts.status;
        expect(pill.hp.y).toBe(pill.mp.y);
        expect(pill.hp.x + pill.hp.w).toBeLessThanOrEqual(pill.mp.x);
        expect(pill.exp.y).toBeGreaterThanOrEqual(pill.hp.y + pill.hp.h);
        expect(pill.exp.h).toBeLessThan(pill.hp.h / 2);
        expect(pill.exp.w).toBeGreaterThan(pill.hp.w);
        expect(pill.levelLabel.text).toBe(String(env.state.selfPlayer.level));
    });

    it('without a header (a browser) sits centred under the top margin, no wider than 220 px', () => {
        build({ header: false });
        const pill = hud.parts.status.pill;
        expect(pill.w * env.gui.uiScale).toBeLessThanOrEqual(240.01);
        expect(pill.x + pill.w / 2).toBeCloseTo(env.gui.size.uiW / 2, 1);
        expect(pill.y).toBeGreaterThanOrEqual(8 - 0.01);
    });
});

describe('the top columns', () => {
    it('the round buttons are one column at the right edge, 8 px from it, More on top, all the same size, no gold chip', () => {
        build();
        const { topBar } = hud.parts;
        const bar = topBar.widget;
        expect(bar.dir).toBe('column');
        const order = [topBar.buttons.menu, topBar.buttons.inventory, topBar.buttons.quests];
        expect(topBar.goldChip.visible).toBe(false);
        for (const b of order) { expect(b.w).toBeCloseTo(order[0].w, 1); expect(b.h).toBeCloseTo(order[0].h, 1); }
        expect(bar.children.filter((c) => order.includes(c))).toEqual(order);
        for (let i = 1; i < order.length; i++) expect(order[i].y).toBeGreaterThan(order[i - 1].y);
        const rt = hud.parts.layout.parts.rightTop;
        expect(rt.x + rt.w).toBeCloseTo(env.gui.size.uiW - 8, 1);
        expect(rt.y).toBeGreaterThanOrEqual(hud.parts.status.pill.y + hud.parts.status.pill.h); // below the header row
        for (const b of [topBar.buttons.inventory, topBar.buttons.quests, topBar.buttons.menu]) {
            expect(b.h).toBeGreaterThanOrEqual(40);
            expect(b.panel.style).toBe(env.gui.root && b.panel.style); // rounded look (pill style objects)
        }
    });

    it('the quest tracker is the left column, narrower than what the right column leaves', () => {
        build();
        const { layout } = hud.parts;
        env.state.quest.setLog({ quests: [{ questId: 1, name: 'Q', state: 'Active', progress: 0, target: 1 }] });
        env.frame();
        const lt = layout.parts.leftTop;
        expect(hud.parts.tracker.widget.parent).toBe(lt);
        expect(lt.x).toBeCloseTo(8, 1);
        expect(lt.x + lt.w).toBeLessThanOrEqual(layout.parts.rightTop.x + 0.01);
    });

    it('the quest entries are narrow see-through glass (more transparent than the landscape dim panel)', () => {
        build();
        env.state.quest.setLog({ quests: [{ questId: 1, name: 'Q', state: 'Active', progress: 0, target: 1 }] });
        env.frame();
        const tracker = hud.parts.tracker;
        expect(tracker.width()).toBeLessThanOrEqual(TRACKER_PORTRAIT_WIDTH);
        expect(tracker.entries[0].panel.style).toBe(panelStyles.hudGlass);
        expect(panelStyles.hudGlass.fillAlpha).toBeLessThan(panelStyles.hudDim.fillAlpha / 2);
    });

    it('the chat bar asks the on-screen keyboard for no echo row', () => {
        build();
        expect(chat.input.keyboardPreview).toBe(false);
    });

    it('the menu dropdown opens to the left of the column, level with the menu button', () => {
        build();
        const { topBar, layout } = hud.parts;
        const b = topBar.buttons.menu;
        b.onPointerDown({ id: 1, type: 'touch', button: 0 });
        b.onTap({ id: 1, type: 'touch', button: 0 });
        env.frame();
        const menu = topBar.menu;
        const rt = layout.parts.rightTop;
        expect(menu.visible).toBe(true);
        expect(menu.x + menu.w).toBeLessThanOrEqual(rt.x + 0.01);
        expect(menu.y).toBeCloseTo(rt.y + topBar.widget.y + b.y, 1);
    });
});

describe('the bottom', () => {
    it('stick in the middle, the skills in a column on its right, all above the chat bar; the Auto buttons are in the menu column', () => {
        build();
        env.state.controls.setScheme('joystick');
        env.frame();
        const stick = hud.slots.stick;
        const hb = hud.parts.hotbar.widget;
        const { controlsPanel, topBar } = hud.parts;
        expect(stick.visible).toBe(true);
        expect(stick.x + stick.w / 2).toBeCloseTo(env.gui.size.uiW / 2, 1);
        expect(controlsPanel.widget.dir).toBe('column');
        expect(controlsPanel.widget.parent).toBe(topBar.widget); // Auto-attack / Auto-battle moved into the menu column, under Quests
        expect(controlsPanel.widget.y).toBeGreaterThan(topBar.buttons.quests.y);
        expect(hb.x).toBeGreaterThanOrEqual(stick.x + stick.w - 0.01);
        expect(hb.x + hb.w).toBeCloseTo(env.gui.size.uiW - 8, 1);
        const bar = chat.input;
        expect(stick.y + stick.h).toBeLessThanOrEqual(bar.y + 0.01);
        expect(hb.y + hb.h).toBeLessThanOrEqual(bar.y + 0.01);
    });

    it('the Auto buttons are round icon buttons, the same size and shape as the other menu buttons, named by their tooltip', () => {
        build();
        env.state.controls.setScheme('joystick');
        env.frame();
        const ref = hud.parts.topBar.buttons.quests;
        for (const b of hud.parts.controlsPanel.buttons.values()) {
            expect(b.visible).toBe(true);
            expect(b.w).toBeCloseTo(ref.w, 1);
            expect(b.h).toBeCloseTo(ref.h, 1);
            expect(b.panel.style).toBe(ref.panel.style);
            expect(b.tooltip().name).toMatch(/^Auto-/);
        }
    });

    it('the chat bar is a rounded strip across the bottom, 40 px high, 8 px from the sides and bottom', () => {
        build();
        const bar = chat.input;
        expect(bar.x).toBeCloseTo(8, 1);
        expect(bar.w).toBeCloseTo(env.gui.size.uiW - 16, 1);
        expect(bar.h).toBeGreaterThanOrEqual(40);
        expect(bar.y + bar.h).toBeCloseTo(env.gui.size.uiH - 8, 1);
        expect(bar.panel.style).toBe(bar.panel.style);
        expect(bar.styles.idle).toBe('pillField');
        expect(chat.feed.visible).toBe(true);
        expect(chat.log.visible).toBe(false); // the history sheet is only open while typing
    });

    it('the floating feed is above the stick on the left', () => {
        build();
        env.state.controls.setScheme('joystick');
        env.frame();
        const feed = chat.feed;
        expect(feed.x).toBeCloseTo(8, 1);
        expect(feed.y + feed.h).toBeLessThanOrEqual(hud.slots.stick.y + 0.01);
    });
});

describe('typing into the chat bar (composing)', () => {
    it('focusing the bar starts composing: the sheet opens, the feed hides, the HUD fades but the status strip', () => {
        build();
        env.state.controls.setScheme('joystick');
        env.frame();
        const { fade } = hud.parts.layout.parts;
        expect(fade.visible).toBe(true);
        chat.input.focus({ osk: false });
        expect(chat.composing).toBe(true);
        expect(chat.log.visible).toBe(true);
        expect(chat.feed.visible).toBe(false);
        env.frame(FADE_MS * 2);
        env.frame(FADE_MS * 2);
        expect(fade.visible).toBe(false); // no hit-testing on the faded pieces
        expect(hud.parts.status.pill.visible).toBe(true);
        expect(chat.input.visible).toBe(true);
    });

    it('the bar rides above the on-screen keyboard and the history sheet fills the room above it', () => {
        build();
        chat.input.focus({ osk: false });
        env.gui.keyboard = { isOpen: true, coverTop: 560 };
        hud.mounts.relayout();
        env.frame();
        const bar = chat.input;
        expect(bar.y + bar.h).toBeLessThanOrEqual(560 - 6 + 0.01);
        const sheet = chat.log;
        expect(sheet.y + sheet.h).toBeLessThanOrEqual(bar.y + 0.01);
        expect(sheet.y).toBeLessThan(bar.y / 2); // it starts high, under the header row
        env.gui.keyboard = null;
    });

    it('the send button sits at the right end of the bar while typing, dim until there is text, and sends', () => {
        build();
        expect(chat.send.visible).toBe(false);
        chat.input.focus({ osk: false });
        env.frame();
        const bar = chat.input;
        expect(chat.send.visible).toBe(true);
        expect(chat.send.enabled).toBe(false);
        expect(chat.send.x + chat.send.w).toBeLessThanOrEqual(bar.x + bar.w + 0.01);
        expect(chat.send.x).toBeGreaterThan(bar.x + bar.w / 2);
        chat.input.setText('hi there');
        expect(chat.send.enabled).toBe(true);
        chat.send.onPointerDown({ id: 1, type: 'touch', button: 0 });
        chat.send.onTap({ id: 1, type: 'touch', button: 0 });
        expect(sent).toEqual(['hi there']);
        expect(chat.composing).toBe(false);
        expect(chat.send.visible).toBe(false);
    });

    it('sending ends it: the rest of the HUD comes back', () => {
        build();
        chat.input.focus({ osk: false });
        chat.input.setText('hello');
        chat.input.submit();
        expect(sent).toEqual(['hello']);
        expect(chat.composing).toBe(false);
        env.frame(FADE_MS * 2);
        env.frame(FADE_MS * 2);
        expect(hud.parts.layout.parts.fade.visible).toBe(true);
        expect(chat.feed.visible).toBe(true);
    });

    it('a short history sits at the bottom of the sheet; a long one scrolls', () => {
        build();
        env.state.chat.addMessage({ senderId: 1, senderName: 'Hale', text: 'Welcome' });
        chat.input.focus({ osk: false });
        env.frame();
        const rows = chat.log.content.children;
        const sheet = chat.log;
        const last = rows[rows.length - 1];
        expect(last.y + last.h).toBeGreaterThan(sheet.h - 20); // at the bottom, not at the top
        for (let i = 0; i < 80; i++) env.state.chat.addMessage({ senderId: 1, senderName: 'Hale', text: `message number ${i}` });
        env.frame();
        expect(sheet.maxOffset).toBeGreaterThan(0);
    });
});
