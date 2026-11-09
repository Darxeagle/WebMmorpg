// The in-canvas "let the Telegram bot write to you" strip (gui/hud/botBanner.js) and its place in the HUD layout: it takes the top of the safe area, the rest of
// the HUD sits below it, its buttons call the controller, and it goes when the bot can write.
import { describe, it, expect, afterEach } from 'vitest';
import { createHudGui } from '../../../src/gui/hud/index.js';
import { BotBannerController } from '../../../src/app/controllers/botBannerController.js';
import { BotReachabilityModel } from '../../../src/model/botReachability.js';
import { Button } from '../../../src/gui/render/button.js';
import { Label } from '../../../src/gui/render/label.js';
import { Texture } from '../../../src/render/pixiDeps.js';
import { guiScaleFor } from '../../../src/core/uiScale.js';
import { makeHudEnv, findAll } from './hudEnv.js';

const START = 'https://t.me/webrpg_bot?start=game';
const DATA = {
    banner: ['Let the bot write to you, it tells you what your hero did while you were away.'],
    bannerQuest: ['Allow the bot to send messages'],
    buttons: { allow: 'Allow', openBot: 'Open bot' },
    rules: { afterMinutes: 5, afterFirstLevelUp: true },
};
const HEADER = { top: 28, height: 34, left: 90, right: 90 };
const TG_SAFE = { left: 0, top: 62, right: 0, bottom: 0 };

let env;
let hud;
let bot;
let controller;
let popups;
let opened;
afterEach(() => env.dispose());

/** The fake text service sets every text on one line; this one wraps at the max width (6 UI px a character, 14 high a line, capped at maxLines). */
function wrappingText(text, _style, _scale, _res, maxW = 0, maxLines = 0) {
    const full = String(text).length * 6;
    const lines = maxW > 0 ? Math.min(maxLines > 0 ? maxLines : Infinity, Math.max(1, Math.ceil(full / maxW))) : 1;
    return { text, texture: Texture.EMPTY, tw: maxW > 0 ? Math.min(full, maxW) : full, th: 14 * lines, padX: 1, padY: 1, refs: 0 };
}

/** The rectangle of `w` in the strip's own space (the strip nests its parts: a HeadRow or a column, then the widget). */
function inStrip(strip, w) {
    const a = w.globalPos({ x: 0, y: 0 });
    const s = strip.globalPos({ x: 0, y: 0 });
    return { x: a.x - s.x, y: a.y - s.y, w: w.w, h: w.h };
}

function build({ w = 390, h = 844, portrait = true, header = true, withController = true, wrap = false, text = null, allowsWrite = false } = {}) {
    env = makeHudEnv({ w, h, scale: portrait ? guiScaleFor(w, h) : 1, tgSafe: header ? TG_SAFE : null, tgHeader: header ? HEADER : null });
    if (wrap) env.renderer.registry.acquireText = wrappingText;
    env.state.beginSession(1);
    env.state.isGuest = false;
    bot = new BotReachabilityModel();
    bot.applyAuth({ success: true, botReachable: false, botStartUrl: START });
    popups = [];
    opened = [];
    const access = {
        inTelegram: () => true, userId: () => '7', allowsWriteToPm: () => allowsWrite, canRequestWriteAccess: () => true,
        requestWriteAccess: (cb) => popups.push(cb), openBot: (url) => opened.push(url), onActivated: () => () => {},
    };
    const commands = { requestBotReachability: () => true, reportWriteAccess: () => true };
    controller = new BotBannerController({ state: env.state, bot, commands, access, data: text ? { ...DATA, banner: [text] } : DATA });
    hud = createHudGui({ gui: env.gui, state: env.state, renderer: env.renderer, clock: env.clock, controllers: withController ? { botBanner: controller } : null });
    hud.setActive(true);
    env.frame();
    env.frame();
}

function showStrip() {
    env.state.selfPlayer.emit('level_up', 2);
    env.frame();
    env.frame();
}

function tap(button) {
    const e = { id: 1, type: 'touch', button: 0 };
    button.onPointerDown(e);
    button.onPointerUp(e);
    button.onTap(e);
}

describe('the strip in the HUD', () => {
    it('is not there before the controller says so, and takes no space', () => {
        build();
        const strip = hud.parts.botBanner.widget;
        expect(strip.visible).toBe(false);
        expect(hud.parts.layout.visible).toBe(true);
    });

    it('a HUD built without a controller has no strip at all', () => {
        build({ withController: false });
        expect(hud.parts.botBanner).toBe(null);
        env.frame();
    });

    it('upright under Telegram\'s header: across the safe area top, with its text and both buttons inside it', () => {
        build();
        showStrip();
        const strip = hud.parts.botBanner.widget;
        const safeTop = env.gui.size.safe.t;
        expect(strip.visible).toBe(true);
        expect(strip.y).toBeCloseTo(safeTop, 1); // right under the header row
        expect(strip.x).toBe(0);
        expect(strip.w).toBeCloseTo(env.gui.size.uiW, 1);
        expect(strip.label.text).toBe(DATA.banner[0]);
        const [allow, open] = strip.buttons();
        expect(allow.label.text).toBe('Allow');
        expect(open.label.text).toBe('Open bot');
        const [la, a, o] = [strip.label, allow, open].map((b) => inStrip(strip, b));
        for (const b of [la, a, o]) {
            expect(b.x).toBeGreaterThanOrEqual(0);
            expect(b.x + b.w).toBeLessThanOrEqual(strip.w + 0.01);
            expect(b.y).toBeGreaterThanOrEqual(0);
            expect(b.y + b.h).toBeLessThanOrEqual(strip.h + 0.01);
        }
        // Narrow: the text across the top, the buttons under it side by side.
        expect(a.y).toBeGreaterThanOrEqual(la.y + la.h);
        expect(o.y).toBe(a.y);
        expect(o.x).toBeGreaterThanOrEqual(a.x + a.w);
    });

    it('upright: the text keeps the left padding, the buttons are centred under it, the height is padding + text + gap + buttons', () => {
        build({ wrap: true, text: 'x'.repeat(120) }); // 720 UI px of text: wraps into 3 lines across the padded strip
        showStrip();
        const strip = hud.parts.botBanner.widget;
        const [la, a, o] = [strip.label, ...strip.buttons()].map((b) => inStrip(strip, b));
        expect(la.x).toBeCloseTo(8, 3);
        expect(la.y).toBeCloseTo(8, 3);
        expect(strip.label.h).toBe(14 * 3);
        expect(a.x - 8).toBeCloseTo(strip.w - 8 - (o.x + o.w), 0); // equal room left and right of the button block
        expect(a.y).toBeCloseTo(8 + la.h + 8, 3);
        expect(strip.h).toBeCloseTo(8 + la.h + 8 + Math.max(a.h, o.h) + 8, 3);
    });

    it('upright: the rest of the HUD starts below the strip; the status strip stays in the header row', () => {
        build();
        const beforeLeft = hud.parts.layout.parts.leftTop.y;
        const beforeRight = hud.parts.layout.parts.rightTop.y;
        const pillY = hud.parts.status.pill.y;
        showStrip();
        const strip = hud.parts.botBanner.widget;
        expect(hud.parts.status.pill.y).toBe(pillY);
        expect(hud.parts.layout.parts.leftTop.y).toBeCloseTo(beforeLeft + strip.h, 1);
        expect(hud.parts.layout.parts.rightTop.y).toBeCloseTo(beforeRight + strip.h, 1);
        expect(hud.parts.layout.parts.leftTop.y).toBeGreaterThanOrEqual(strip.y + strip.h);
        expect(hud.parts.layout.parts.rightTop.y).toBeGreaterThanOrEqual(strip.y + strip.h);
    });

    it('landscape: one row, the text on the left and the buttons on the right; the HUD corners drop below it', () => {
        build({ w: 844, h: 390, portrait: false, header: false });
        const beforeLeft = hud.parts.layout.parts.leftTop.y;
        showStrip();
        const strip = hud.parts.botBanner.widget;
        const [a, o] = strip.buttons().map((b) => inStrip(strip, b));
        const la = inStrip(strip, strip.label);
        expect(strip.y).toBe(0);
        expect(strip.w).toBe(844);
        expect(la.x).toBeLessThan(a.x);
        expect(la.x + la.w).toBeLessThanOrEqual(a.x);
        expect(a.y).toBe(o.y);
        expect(o.x + o.w).toBe(strip.w - 8); // right-aligned against the padding
        expect(a.y + a.h).toBeLessThanOrEqual(strip.h);
        expect(strip.h).toBeLessThan(80); // thin
        expect(hud.parts.layout.parts.leftTop.y).toBeCloseTo(beforeLeft + strip.h, 1);
    });

    it('landscape: a long text wraps to two lines in the room the buttons leave and the strip grows with it', () => {
        build({ w: 844, h: 390, portrait: false, header: false, wrap: true, text: 'x'.repeat(200) }); // 1200 UI px of text
        showStrip();
        const strip = hud.parts.botBanner.widget;
        const [a, o] = strip.buttons().map((b) => inStrip(strip, b));
        const la = inStrip(strip, strip.label);
        expect(strip.label.h).toBe(14 * 2); // two lines at most, however long
        expect(la.x + la.w).toBeLessThanOrEqual(a.x - 8); // the buttons' room is not the text's
        expect(strip.h).toBe(8 * 2 + Math.max(strip.label.h, a.h, o.h));
        expect(la.y).toBe(Math.round((strip.h - 16 - la.h) / 2) + 8); // centred on the row
        expect(a.y).toBe(Math.round((strip.h - 16 - a.h) / 2) + 8);
    });

    it('turning the window between upright and landscape moves the same widgets (nothing is lost or doubled)', () => {
        build();
        showStrip();
        const strip = hud.parts.botBanner.widget;
        for (const width of [844, 390, 844, 390]) {
            strip.fit(width);
            expect(findAll(strip, Button)).toEqual([strip.allowButton, strip.openButton]);
            expect(findAll(strip, Label).filter((l) => !(l.parent instanceof Button))).toEqual([strip.label]); // a button has its own text label
            const holder = width >= 500 ? strip.head : strip.buttonRow;
            expect(strip.allowButton.parent).toBe(holder);
            expect(strip.openButton.parent).toBe(holder);
            expect(strip.label.parent).toBe(width >= 500 ? strip.head : strip.col);
            expect(strip.h).toBeGreaterThan(0);
        }
    });

    it('the hotbar stays where it was: the strip pushes the top of the HUD, not the bottom', () => {
        build({ w: 844, h: 390, portrait: false, header: false });
        const hotbarY = hud.parts.hotbar.widget.y;
        showStrip();
        expect(hud.parts.hotbar.widget.y).toBe(hotbarY);
    });

    it('with the launch data already allowing writes there is one button: only the Start link', () => {
        build({ allowsWrite: true });
        showStrip();
        const strip = hud.parts.botBanner.widget;
        expect(strip.buttons()).toHaveLength(1);
        expect(strip.openButton.visible).toBe(true);
        expect(strip.allowButton.visible).toBe(false);
    });

    it('the buttons call the controller: allow opens Telegram\'s popup, open bot opens the Start link', () => {
        build();
        showStrip();
        const strip = hud.parts.botBanner.widget;
        tap(strip.allowButton);
        expect(popups).toHaveLength(1);
        tap(strip.openButton);
        expect(opened).toEqual([START]);
    });

    it('goes when the server says the bot can write, and the HUD returns to its place', () => {
        build();
        const beforeLeft = hud.parts.layout.parts.leftTop.y;
        showStrip();
        expect(hud.parts.layout.parts.leftTop.y).toBeGreaterThan(beforeLeft);
        bot.applyReachability({ reachable: true });
        env.frame();
        env.frame();
        expect(hud.parts.botBanner.widget.visible).toBe(false);
        expect(hud.parts.layout.parts.leftTop.y).toBe(beforeLeft);
    });

    it('swallows a tap inside its own rectangle (the character must not walk) and nothing outside it', () => {
        build({ w: 844, h: 390, portrait: false, header: false });
        showStrip();
        const strip = hud.parts.botBanner.widget;
        const at = inStrip(strip, strip.label);
        const textHit = env.gui.root.pick(strip.x + at.x + 2, strip.y + at.y + 2);
        expect(textHit).toBeTruthy();
        const belowStrip = env.gui.root.pick(844 / 2, strip.h + 30);
        expect(belowStrip).toBe(null); // the world below is untouched
    });

    it('the buttons are real Button widgets of the existing set', () => {
        build();
        showStrip();
        const strip = hud.parts.botBanner.widget;
        expect(findAll(strip, Button)).toEqual([strip.allowButton, strip.openButton]);
    });

    it('dispose removes the strip from the tree, whichever layout it was in, and leaves no holder behind', () => {
        for (const [w, h, portrait] of [[390, 844, true], [844, 390, false]]) {
            build({ w, h, portrait, header: portrait });
            showStrip();
            const widget = hud.parts.botBanner.widget;
            hud.dispose();
            expect(widget.destroyed).toBe(true);
            expect(widget.head.destroyed).toBe(true);
            expect(widget.buttonRow.destroyed).toBe(true);
            env.dispose();
        }
    });
});

describe('the quest entry in the HUD quest tracker (after a strip button)', () => {
    const entryOf = () => hud.parts.botBanner.entry.widget;
    const list = () => hud.parts.tracker.widget;

    it('is not there before a button was pressed, and the tracker with no quests takes no room', () => {
        build();
        showStrip();
        expect(entryOf().visible).toBe(false);
        expect(list().visible).toBe(false);
    });

    it('pressing a strip button removes the strip and the entry takes the first row of the tracker, with the owner\'s text', () => {
        build();
        showStrip();
        tap(hud.parts.botBanner.widget.allowButton);
        env.frame();
        env.frame();
        expect(hud.parts.botBanner.widget.visible).toBe(false);
        expect(entryOf().visible).toBe(true);
        expect(entryOf().label.text).toBe('Allow the bot to send messages');
        expect(list().visible).toBe(true); // the tracker shows for the entry alone, with no quest at all
        expect(list().children[0]).toBe(entryOf()); // FIRST, before any quest row
        expect(entryOf().parent).toBe(list());
    });

    it('with real quests in the log the entry still comes first and the quest rows follow it', () => {
        build();
        showStrip();
        tap(hud.parts.botBanner.widget.openButton);
        env.frame();
        const rows = hud.parts.tracker.entries.map((e) => e.panel);
        expect(rows.length === 0 || list().children.indexOf(rows[0]) > list().children.indexOf(entryOf())).toBe(true);
        expect(list().children.indexOf(entryOf())).toBe(0);
    });

    it('is the one tappable row: it takes the pointer (the character must not walk) and a tap on it asks again', () => {
        build();
        showStrip();
        tap(hud.parts.botBanner.widget.openButton);
        env.frame();
        expect(entryOf().interactive).toBe(true);
        for (const e of hud.parts.tracker.entries) expect(e.panel.interactive).toBe(false); // the quest rows keep letting taps through
        entryOf().onTap({ id: 2, type: 'touch', button: 0 });
        expect(popups).toHaveLength(1); // the popup was never asked: the entry asks it
        popups[0](false);
        entryOf().onTap({ id: 3, type: 'touch', button: 0 });
        expect(popups).toHaveLength(1); // a tap right after the answer is ignored
        controller.update(1600); // a deliberate tap later
        entryOf().onTap({ id: 4, type: 'touch', button: 0 });
        expect(popups).toHaveLength(2); // the entry always asks the popup again...
        expect(opened).toEqual([START]); // ...and never opens the chat (the strip's own press opened it once)
    });

    it('follows the tracker: narrower in the upright HUD, glass look with it, and wraps its text to the width', () => {
        build();
        showStrip();
        tap(hud.parts.botBanner.widget.allowButton);
        env.frame();
        hud.parts.tracker.setWidth(168);
        expect(entryOf().w).toBe(168);
        hud.parts.tracker.setGlass(true);
        hud.parts.tracker.setGlass(false);
        expect(entryOf().w).toBe(168);
        hud.parts.tracker.setWidth(230);
        expect(entryOf().w).toBe(230);
    });

    it('goes (and the tracker with it, when it has no quests) once the bot can write', () => {
        build();
        showStrip();
        tap(hud.parts.botBanner.widget.allowButton);
        env.frame();
        expect(list().visible).toBe(true);
        bot.applyReachability({ reachable: true });
        env.frame();
        expect(entryOf().visible).toBe(false);
        expect(list().visible).toBe(false);
    });

    it('dispose destroys it with the HUD', () => {
        build();
        showStrip();
        tap(hud.parts.botBanner.widget.allowButton);
        env.frame();
        const widget = entryOf();
        hud.dispose();
        expect(widget.destroyed).toBe(true);
    });
});
