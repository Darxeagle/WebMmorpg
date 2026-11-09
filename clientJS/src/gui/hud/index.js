// The in-game HUD drawn inside the Pixi canvas (D21): the gui port of ui/hud.js. Assembles the HUD pieces on `gui.layers.hud`, binds them to the
// models and lays them out (virtual UI space, margins like Telegram's own header buttons, inside the Telegram safe area).
//
//   const hud = createHudGui({ gui, state, session, commands, controllers, renderer, win, clock, query, fpsExtras, mobile });
//   hud.events        Emitter: 'openWindow'(name: 'inventory' | 'quests' | 'journal' | 'settings'), 'logout', 'switch_character', 'link_account' (app.js handles them),
//                     'openAutoQuest'(questId) (a tap on a glowing auto-quest row of the tracker, hud/autoQuestRows.js; the windows open the offer with no NPC)
//   hud.onSkill      SETTABLE (templateId, force) -> void, called on a hotbar slot press (pointer DOWN); defaults to controllers.hotbar.press
//   hud.setActive(b)  show / hide the whole HUD (hidden = nothing drawn, no pointer taken, hotbar poll and fps counter stopped)
//   hud.setArmedSkill(templateId | null)    marks the armed ground skill's slot (also follows controllers.hotbar 'aim_changed' by itself)
//   hud.flash(text)   the 1.5 s feedback line above the hotbar (a gui toast);   hud.showNotice(text)   the centred pill ('' clears it)
//   hud.mobile        true on a phone / tablet, false on a PC (core/device.js; the `mobile` option or `?phone=1|0` override it)
//
// ONE ARRANGEMENT (owner's spec 2026-11-08, laid out by HudLayout.arrange): the MOBILE UPRIGHT design (owner's sketch 2026-10-31) is the reference and
// every other case reuses its pieces; two switches pick the variant: gui.portrait (the WINDOW is upright; flips live) and `mobile` (the device).
//   upright   the player's pill (level, HP | MP, a thin EXP bar) sits centred between Telegram's Close and menu buttons (gui.header; below the safe top
//             when there is no header); the menu is a column of round buttons at the right edge: More, Bag, Quests, Auto-attack, Auto-battle; the chat
//             BAR spans the bottom (the place of Telegram's own message bar) with the floating feed above it.
//   landscape the pill is at the left (after Telegram's Close button), the menu is the same buttons in a ROW at the right (before Telegram's menu button;
//             More is the rightmost); the chat is a corner column at the bottom left (the bar, the feed above it, the history sheet in that column).
//   mobile    the skills are a column at the bottom right, the stick (joystick scheme) is centred above the bottom stack upright, and right of the
//             skills column in landscape.   PC: no stick, the skills are a ROW at the bottom (above the chat bar upright, centred in landscape).
//   always    the target frame hangs right under the player's pill (same left edge and width); the left column under it holds the buffs and the quest tracker (the guest's "Log in" and the bot prompt are rows of the tracker); the onboarding hint is centred
//             on the screen right under the character. "More" opens the dropdown (Journal, Settings, Switch Character, Log Out).
// Tapping the chat bar = COMPOSING (chat.composing): the bar rides above the on-screen keyboard, the history sheet opens and every other piece
// fades away but the player's pill.
//   hud.slots         { chat, stick }: EMPTY containers the integration fills; the HUD owns their place and size (re-set on every resize):
//       stick     200 x 200 UI px; visible only in the joystick scheme
//       chat      the whole window: the Chat inside is laid out by rects (`chat.layoutPortrait`), always shown
//   hud.mounts        { chat, stick, topBar, questTracker, hotbar, setComposing(on), relayout() }
//   hud.fps           the in-gui counter ({ setVisible, update, ... });  hud.banner  { show(text?), hide(), isShown() } the reconnect strip
//   The bot strip ("let the Telegram bot write to you", gui/hud/botBanner.js, drawn from controllers.botBanner when the controllers have one; hud.parts.botBanner)
//   takes the top of the safe area while it shows and the rest of the HUD is laid out below it, so it never covers a piece.
//   hud.parts         the piece objects (status, target, buffs, topBar, tracker, nag, autoQuests, controlsPanel, hotbar, hint, botBanner) for tests and tools
//   hud.dispose()
// The reconnect banner follows session.reconnector ('start' / 'cancelled' / 'recovered' / 'gaveUp') and the session's characterSelected /
// sessionRejected / sessionReplaced events by itself.

import { Emitter } from '../../core/emitter.js';
import { Widget, Flow } from '../core/widget.js';
import { safeRect } from '../core/layout.js';
import { tapSize } from '../core/theme.js';
import { ctx } from '../core/context.js';
import { detectMobile } from '../../core/device.js';
import { createBinds } from './binds.js';
import { createPlayerStatus } from './playerStatus.js';
import { createBuffRow } from './buffRow.js';
import { createTargetFrame } from './targetFrame.js';
import { createQuestTracker, TRACKER_WIDTH, TRACKER_PORTRAIT_WIDTH } from './questTracker.js';
import { createTopBar } from './topBar.js';
import { createHotbar, FLASH_MS, SKILL_TOAST_MS } from './hotbar.js';
import { createControlsPanel, createGuestNag } from './controlsPanel.js';
import { createBanner, bindReconnector } from './banner.js';
import { createBotBanner } from './botBanner.js';
import { createAutoQuestRows } from './autoQuestRows.js';
import { createHintLine } from './hintLine.js';
import { createFps } from './fps.js';

export const STICK_SIZE = 200;
/** The portrait HUD's side margin: the distance Telegram's own header buttons keep from the screen edge (UI px). */
export const PORTRAIT_MARGIN = 8;
/** The height of the status strip: the Telegram header buttons' own height (UI px). */
export const HEADER_ROW = 29;
const PILL_MAX = 220;
const FEED_MAX = 240;
const FEED_HEIGHT = 140;
/** Landscape: the width of the chat corner column (bar, feed above it) and of the bar while it is typed into (UI px). */
const CHAT_COLUMN = 280;
const CHAT_COMPOSE = 440;
/** The onboarding hint: at most this wide, and this far (UI px) below the screen centre, where the hero stands, so it reads under the character. */
const HINT_MAX = 300;
const HINT_BELOW = 52;
/** How long the pieces take to fade when the chat starts / ends composing. */
export const FADE_MS = 160;
const COLUMN_GAP = 6;
/** The gap between the player's pill and the target frame under it (UI px). */
const TARGET_GAP = 4;

const rect = { x: 0, y: 0, w: 0, h: 0 };

/** The HUD's own layout: places the columns, the slots and the hotbar by hand against the safe area (children are measured before this runs). */
class HudLayout extends Widget {
    constructor(parts) {
        super({ name: 'HudLayout' });
        this.parts = parts;
        this.setAnchor('fill');
        this._toastOffset = -1;
        /** Portrait: the chat is being typed into (the pieces in `fade` dissolve, the bar rides above the keyboard). */
        this.composing = false;
        this._fadeLevel = 1;
        this._pr = { bar: { x: 0, y: 0, w: 0, h: 0 }, feed: { x: 0, y: 0, w: 0, h: 0 }, history: { x: 0, y: 0, w: 0, h: 0 } };
    }

    /** Starts / ends composing: the pieces of `parts.fade` fade out / in (FADE_MS), the chat bar and history take over the screen. */
    setComposing(on) {
        on = Boolean(on);
        if (on === this.composing) return;
        this.composing = on;
        this.requestUpdate();
        this.invalidate();
    }

    onUpdate(dtMs) {
        const target = this.composing ? 0 : 1;
        if (this._fadeLevel === target) return false;
        const step = dtMs / FADE_MS;
        this._fadeLevel = target > this._fadeLevel ? Math.min(1, this._fadeLevel + step) : Math.max(0, this._fadeLevel - step);
        const fade = this.parts.fade;
        fade.alpha = this._fadeLevel;
        fade.visible = this._fadeLevel > 0.01; // invisible = no hit-testing: a faded stick or slot takes no press
        return this._fadeLevel !== target;
    }

    /**
     * The ONE arrangement (see the header). The mobile (upright) design is the reference; the other cases reuse its pieces:
     *   upright:    pill centred between Telegram's buttons, the menu a column at the right, the chat bar across the bottom;
     *   landscape:  pill at the left, the menu a row at the right, the chat a corner column (bar at the bottom, the feed above it);
     *   mobile:     the skills a column at the bottom right (+ the stick); PC: the skills a row at the bottom, no stick.
     * All numbers are CSS px divided by the gui scale, so the margins match Telegram's.
     */
    arrange(g) {
        const p = this.parts;
        const portrait = Boolean(g.portrait);
        const mobile = p.mobile;
        const m = PORTRAIT_MARGIN;
        const gap = 6;
        const x0 = rect.x + m;
        const x1 = rect.x + rect.w - m;
        const avail = Math.max(0, x1 - x0);
        const header = g.header;
        const rowH = HEADER_ROW;
        const pill = p.status.pill;
        const rt = p.rightTop;

        // ---- top row: the player's pill and the menu --------------------------------------------------------------------------------
        let rowBottom;
        if (portrait) {
            if (header.h > 0) {
                const h = Math.min(rowH, header.h);
                const left = rect.x + header.l + gap;
                const right = rect.x + rect.w - header.r - gap;
                pill.place(left, header.y + (header.h - h) / 2, Math.max(60, right - left), h);
                rowBottom = rect.y;
            } else {
                const w = Math.min(avail, PILL_MAX);
                pill.place(rect.x + (rect.w - w) / 2, rect.y + m, w, rowH);
                rowBottom = rect.y + m + rowH;
            }
            rt.place(x1 - rt.w, rowBottom + gap, rt.w, rt.h);
        } else {
            // The pill goes left of the menu row; Telegram's own buttons keep their room (header.l / header.r are 0 without a header).
            const bandTop = header.h > 0 ? header.y : rect.y + m;
            const bandH = header.h > 0 ? header.h : Math.max(rowH, rt.h);
            const left = header.h > 0 ? rect.x + header.l + gap : x0;
            const right = header.h > 0 ? rect.x + rect.w - header.r - gap : x1;
            rt.place(right - rt.w, bandTop + (bandH - rt.h) / 2, rt.w, rt.h);
            const h = header.h > 0 ? Math.min(rowH, header.h) : rowH;
            const w = Math.max(60, Math.min(PILL_MAX, rt.x - gap - left));
            pill.place(left, rt.y, w, h); // top edges of the pill and the menu buttons line up
            rowBottom = header.h > 0 ? rect.y : bandTop + bandH;
        }
        // The menu dropdown ("More"): left of the column (upright), under the row (landscape); right-aligned to the menu button.
        const menu = p.menu;
        if (portrait) menu.place(x1 - rt.w - gap - menu.w, rt.y + p.topBar.y + p.menuButton.y, menu.w, menu.h);
        else menu.place(rt.x + rt.w - menu.w, rt.y + rt.h + 4, menu.w, menu.h);
        const colTop = rt.y + rt.h + gap;

        // ---- left column: target, buffs, tracker (the onboarding hint is placed at the end: under the character) ---
        // The target frame: right under the player's pill, the same left edge and width, in every layout (upright, landscape, Telegram header or not).
        // Upright it never reaches the menu column at the right.
        const tf = p.target;
        let top = rowBottom + gap;
        if (tf.visible) {
            const targetW = Math.max(60, portrait ? Math.min(pill.w, rt.x - gap - pill.x) : pill.w);
            tf.setWidth(targetW);
            tf.place(pill.x, pill.y + pill.h + TARGET_GAP, targetW, tf.h);
            top = Math.max(top, tf.y + tf.h + gap);
        } else {
            top = Math.max(top, pill.y + pill.h + gap);
        }
        const tw = Math.max(120, portrait ? Math.min(TRACKER_PORTRAIT_WIDTH, avail - rt.w - gap) : Math.min(TRACKER_WIDTH, avail * 0.35));
        if (p.tracker.width() !== tw) p.tracker.setWidth(tw);
        const lt = p.leftTop;
        lt.place(x0, top, lt.w, lt.h);
        const leftBottom = lt.y + lt.h;

        // ---- bottom: the chat, the skills, the stick ---------------------------------------------------------------------------------
        const barH = tapSize();
        const barBottom = rect.y + rect.h - m;
        const idleBarTop = barBottom - barH;
        const kb = g.keyboard;
        const kbTop = this.composing && kb && kb.isOpen ? kb.coverTop : Infinity;
        const barTop = Math.min(idleBarTop, kbTop - 6 - barH);
        const stick = p.slots.stick;
        const stickOn = stick.visible;
        const hb = p.hotbar;
        const hbApi = p.hotbarApi;
        const chatW = portrait ? avail : Math.min(CHAT_COLUMN, avail * 0.4);
        let feedBottom; // where the floating feed ends
        let toastFloor; // landscape: the top of whatever stands at the bottom centre (the toasts stack above it)

        if (portrait) {
            let stack = idleBarTop - 4;
            if (!mobile) { // PC: the skills are a row right above the chat bar
                hbApi.setVertical(false);
                if (hb.w !== avail) hb.setSize(avail, hb.h);
                hb.place(x0, stack - hb.h, avail, hb.h);
                stack = hb.y - gap;
            } else { // mobile: the column at the right edge, down to the chat bar
                const limit = Math.max(rowH, stack - colTop);
                hbApi.setVertical(true, limit);
                hb.place(x1 - hb.w, stack - hb.h, hb.w, hb.h);
            }
            if (stickOn) stick.place(rect.x + (rect.w - stick.w) / 2, stack - stick.h, stick.w, stick.h);
            feedBottom = (stickOn ? stack - stick.h : stack) - gap;
        } else {
            if (mobile) { // the column at the right edge under the menu row; the stick left of it
                const limit = Math.max(rowH, barBottom - colTop);
                hbApi.setVertical(true, limit);
                hb.place(x1 - hb.w, barBottom - hb.h, hb.w, hb.h);
                if (stickOn) stick.place(hb.x - gap - stick.w, barBottom - stick.h, stick.w, stick.h);
                toastFloor = barBottom;
            } else { // PC: the row at the bottom, centred on the screen when the chat column leaves the room
                const left = x0 + chatW + gap;
                const sym = 2 * (rect.x + rect.w / 2 - left);
                const first = hbApi.entries[0];
                const natural = first ? hbApi.entries.length * (first.slot.w + 2) : 0; // the one-row width of all the slots
                const w = sym >= Math.max(200, natural) ? sym : Math.max(60, x1 - left); // centred only while the whole row fits that way
                hbApi.setVertical(false);
                if (hb.w !== w) hb.setSize(w, hb.h);
                hb.place(left, barBottom - hb.h, w, hb.h);
                if (stickOn) stick.place(x1 - stick.w, hb.y - gap - stick.h, stick.w, stick.h);
                toastFloor = hb.y;
            }
            feedBottom = barTop - gap;
        }

        // The chat rects: the bar at the bottom, the floating feed above it (upright: above the stick), the history sheet over the screen above the bar.
        const feedW = portrait ? Math.min(avail * 0.7, FEED_MAX) : chatW;
        let feedH = FEED_HEIGHT;
        if (!portrait) feedH = Math.max(50, Math.min(feedH, feedBottom - (leftBottom + gap)));
        const feedTop = feedBottom - feedH;
        const histTop = rowBottom + gap;
        const barW = portrait || !this.composing ? chatW : Math.min(avail, CHAT_COMPOSE);
        const pr = this._pr;
        pr.bar.x = x0; pr.bar.y = barTop; pr.bar.w = barW; pr.bar.h = barH;
        pr.feed.x = x0; pr.feed.y = feedTop; pr.feed.w = feedW; pr.feed.h = feedH;
        pr.history.x = x0; pr.history.y = histTop; pr.history.w = barW; pr.history.h = Math.max(80, barTop - gap - histTop);
        const slot = p.slots.chat;
        slot.place(0, 0, g.size.uiW, g.size.uiH);
        const chat = p.chat();
        if (chat) chat.layoutPortrait(pr, g.size.uiW, g.size.uiH);

        // The onboarding hint: centred on the screen right under the character (the camera keeps the hero at the centre), never over the menu column,
        // the skills column or the chat bar.
        const hint = p.hint;
        const sideRoom = Math.max(rt.w, mobile ? hb.w : 0) + gap;
        hint.setSpan(Math.max(60, Math.min(avail - 2 * sideRoom, HINT_MAX)));
        if (hint.widget.visible && hint.widget.h > 0) {
            const hh = hint.widget.h;
            const below = g.size.uiH / 2 + HINT_BELOW; // the world fills the window: the hero stands at its centre, not the safe area's
            const hy = Math.max(rowBottom + gap, Math.min(below, barTop - gap - hh));
            hint.widget.place((g.size.uiW - hint.widget.w) / 2, hy, hint.widget.w, hh);
        }

        // The feedback toasts stack above the bottom centre (upright: above the feed).
        const stackTop = portrait ? feedTop : toastFloor;
        const offset = Math.round(rect.y + rect.h - stackTop) + 4;
        if (offset !== this._toastOffset) {
            this._toastOffset = offset;
            g.toasts.setBottomOffset(offset);
        }
    }

    onArrange() {
        const g = ctx.gui;
        if (!g) return;
        safeRect(g.size, rect);
        this.parts.fade.place(0, 0, g.size.uiW, g.size.uiH);
        // The bot strip, while it shows, takes the top of the safe area (under Telegram's header) and the whole HUD is laid out below it.
        const strip = this.parts.botStrip;
        if (strip && strip.visible) {
            const sh = strip.fit(rect.w);
            strip.place(rect.x, rect.y, rect.w, sh);
            rect.y += sh;
            rect.h -= sh;
        }
        this.arrange(g);
    }
}

export function createHudGui({
    gui, state, session = null, commands = null, controllers = null, renderer = gui && gui.renderer, win = globalThis.window,
    doc = win && win.document, clock = null, query = null, fpsExtras = null, mobile = undefined,
}) {
    const binds = createBinds();
    const events = new Emitter();
    const theClock = clock || (session && session.clock) || { now: () => Date.now() };
    const q = query || (session && session.config && session.config.query) || {};
    const api = { onSkill: null, events };
    let active = false;
    /** A phone / tablet (the stick, the skills' column, room for Telegram's buttons) or a PC (core/device.js); fixed for the life of the page. */
    const isMobile = mobile === undefined ? detectMobile(win, q) : Boolean(mobile);

    // ---- the pieces ---------------------------------------------------------------------------------------------------------------
    const status = createPlayerStatus({ state });
    const target = createTargetFrame({ state, clock: theClock });
    const buffs = createBuffRow({ model: state.buffs, catalog: state.buffCatalog, clock: theClock });
    const hit = (e) => {
        const host = renderer && renderer.parent;
        if (!host || !host.getBoundingClientRect) return null;
        const r = host.getBoundingClientRect();
        const sc = gui.uiScale || 1;
        return gui.root.pick((e.clientX - r.left) / sc, (e.clientY - r.top) / sc);
    };
    const controlsPanel = createControlsPanel({ controls: state.controls });
    const topBar = createTopBar({ state, events, hit, doc, extra: controlsPanel.widget }); // the Auto buttons live in the menu strip
    const tracker = createQuestTracker({ state });
    const botBanner = controllers && controllers.botBanner ? createBotBanner({ controller: controllers.botBanner, onEntryChange: () => tracker.render() }) : null;
    if (botBanner) tracker.pin(botBanner.entry); // after a strip button the prompt lives on as the first row of the quest tracker
    const nag = createGuestNag({ state, events, onChange: () => tracker.render() });
    tracker.pin(nag.entry); // the guest's "Log in" is a row of the quest tracker too, under the bot prompt
    // The auto quests the game offers by itself are glowing rows under those (pinned when the first offer comes); a tap on one asks the windows to open it.
    const autoQuests = createAutoQuestRows({ state, tracker, onOpen: (questId) => events.emit('openAutoQuest', questId) });
    const hint = createHintLine({ hints: state.hints });
    const hotbar = createHotbar({
        state, clock: theClock,
        onSkill: (id, force) => { if (typeof api.onSkill === 'function') api.onSkill(id, force); },
        flash: (text) => gui.toast(text, { kind: 'error', ms: FLASH_MS }),
        skillToast: (text) => gui.toast(text, { kind: 'info', ms: SKILL_TOAST_MS }),
    });

    // ---- containers and slots -----------------------------------------------------------------------------------------------------
    // The left column, always: buffs and the quest tracker (the guest's log-in row and the bot prompt are pinned in the tracker).
    const leftTop = new Flow({ dir: 'column', gap: COLUMN_GAP, name: 'LeftTop' });
    leftTop.add(buffs.widget, tracker.widget); // the target frame is NOT here: it hangs right under the player's pill
    // Everything that dissolves while the chat is being typed into: the layout's own pieces but the player's pill and the chat.
    const fade = new Widget({ name: 'HudFade' }); // placed by the layout over the whole window
    const rightTop = new Flow({ dir: 'column', gap: COLUMN_GAP, align: 'end', name: 'RightTop' });
    rightTop.add(topBar.widget);
    const slots = {
        chat: new Widget({ name: 'ChatSlot', w: 320, h: 160 }), // the HUD sizes it to the whole window; the chat inside is laid out by rects
        stick: new Widget({ name: 'StickSlot', w: STICK_SIZE, h: STICK_SIZE, visible: false }),
    };

    const parts = {
        leftTop, rightTop, hotbar: hotbar.widget, hotbarApi: hotbar, slots, menu: topBar.menu, menuButton: topBar.buttons.menu, topBar: topBar.widget,
        target: target.widget, hint, tracker, botStrip: botBanner ? botBanner.widget : null, status, fade, mobile: isMobile, chat: () => slots.chat.children.find((c) => c.layoutPortrait) || null,
    };
    const layout = new HudLayout(parts);
    fade.add(target.widget, leftTop, rightTop, hotbar.widget, slots.stick, hint.widget, topBar.menu);
    if (botBanner) fade.add(botBanner.widget);
    layout.add(fade, status.pill, slots.chat); // the pill is NOT in the fading group: it stays while the chat is typed into
    layout.visible = false;
    gui.layers.hud.add(layout);

    const banner = createBanner({ layer: gui.layers.overlay });
    const fps = createFps({ layer: gui.layers.overlay, renderer, extras: fpsExtras, query: q });
    bindReconnector(banner, session, binds);

    // ---- what depends on the screen -------------------------------------------------------------------------------------------------
    function syncSlots() {
        slots.stick.visible = state.controls.isJoystick();
    }

    // The mobile look is the one look: glass tracker; only the menu's direction follows the window's orientation.
    tracker.setGlass(true);
    let portrait = null;
    function syncSizes() {
        const on = Boolean(gui.portrait);
        if (on !== portrait) {
            portrait = on;
            topBar.setPortrait(on);
            controlsPanel.widget.configure({ dir: on ? 'column' : 'row', align: 'start' });
            layout.invalidate();
        }
        syncSlots();
    }

    binds.on(state.controls, 'scheme_changed', syncSlots);
    binds.on(gui.events, 'resize', syncSizes);
    syncSizes();

    // ---- seams used by app.js / gameModules.js ------------------------------------------------------------------------------------
    if (controllers && controllers.hotbar) {
        const hc = controllers.hotbar;
        api.onSkill = (id, force) => hc.press(id, force);
        binds.on(hc, 'aim_changed', () => {
            const skill = hc.pendingSkill;
            hotbar.setArmed(skill ? Number(skill.templateId ?? 0) : null);
        });
    }

    return Object.assign(api, {
        slots,
        mobile: isMobile,
        mounts: {
            chat: slots.chat, stick: slots.stick, topBar: topBar.widget, questTracker: tracker.widget, hotbar: hotbar.widget,
            /** The chat is being typed into (true) or not; the integration calls it (and again when the keyboard moves). */
            setComposing(on) { layout.setComposing(on); },
            relayout() { layout.invalidate(); },
        },
        fps,
        banner,
        parts: { status, target, buffs, topBar, tracker, nag, controlsPanel, hotbar, hint, layout, botBanner, autoQuests },
        isActive: () => active,
        setActive(on) {
            active = Boolean(on);
            layout.visible = active;
            hotbar.setActive(active);
            fps.setVisible(active);
            if (!active) {
                topBar.closeMenu();
                gui.tooltips.hide();
            }
        },
        setArmedSkill: (templateId) => hotbar.setArmed(templateId),
        flash: (text) => gui.toast(text, { kind: 'error', ms: FLASH_MS }),
        showNotice: (text) => gui.notice(text),
        dispose() {
            active = false;
            binds.dispose();
            for (const part of [status, target, buffs, topBar, autoQuests, tracker, nag, controlsPanel, hotbar, hint, banner, fps, botBanner]) if (part) part.dispose();
            layout.destroy();
        },
    });
}
