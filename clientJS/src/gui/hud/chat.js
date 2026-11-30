// Chat: the proximity chat panel of the in-canvas HUD (port of ui/hud/chat.js + model/chatModel.js). A scrolling log of the last MAX_LINES messages
// ("Name: text", the name bold gold like the DOM) over a TextField input; Enter on the physical keyboard focuses the field from anywhere, Enter in
// the field (or the on-screen keyboard's Enter) sends the trimmed text (200 chars) through commands.sendChatMessage and lets go of the focus.
//
//   const chat = createChat({ state, commands, isActive?, doc?, reserveBelow? });  gui.layers.hud.add(chat)         (createChat = new Chat)
//   chat.input        the TextField (kind 'chat', placeholder 'Press Enter to chat');   chat.log  the ScrollView
//   chat.mode         'full' | 'hidden':  hidden below SHORT_UI_HEIGHT (520 UI px), and below TIGHT_UI_HEIGHT (660) while the joystick scheme shows the stick
//                     (the DOM `#app.short .chat` / `#app.tight .hud.with-stick .chat` rules); re-evaluated on gui resize and scheme_changed
//   chat.focusInput() focuses the field without the on-screen keyboard (what the physical Enter does)
//   chat.setReserveBelow(px)   room under the chat that other HUD pieces use (default: the 200 px stick while the joystick scheme is on, else 0)
//   chat.addMessage({senderName, text})   chat.clear()   (also driven by state.chat 'message_added' / 'cleared')
// SLOTTED   `slotted: true` (the integration in gui/gameGui.js): the chat is a child of `hud.slots.chat`, which covers the whole window; the HUD hands the
//           rects in (layoutPortrait, in EVERY orientation: the bar across the bottom upright, a corner column in landscape) and the chat is never hidden.
// KEYBOARD  while the on-screen keyboard edits the chat input, the chat lifts above it (gui.events 'keyboard' (height, kb)); the input row stays visible.
// PORTRAIT  (gui.portrait; hud/index.js hands the rects in through layoutPortrait): the input is the rounded chat BAR at the very bottom (the place of Telegram's own
//           message bar); the last messages float over the world as a ChatFeed (hud/chatFeed.js, bubbles that fade out by themselves); tapping the bar starts
//           COMPOSING: the bar rides up above the on-screen keyboard, the whole history sheet (log) opens above it and the feed hides. chat.composing and
//           chat.onCompose(bool) tell the HUD, which fades the rest of its pieces away meanwhile.
// Layout: 320 UI px wide (or the safe width), the log 110 UI px high, the input at the 40 CSS px tap size, anchored bottom-left of the safe rect.

import { Widget } from '../core/widget.js';
import { ctx } from '../core/context.js';
import { palette, textStyle, metrics } from '../core/theme.js';
import { safeRect } from '../core/layout.js';
import { Panel } from '../render/panel.js';
import { Label } from '../render/label.js';
import { ScrollView } from '../render/scrollView.js';
import { TextField } from '../keyboard/textField.js';
import { measureTextUi } from '../keyboard/textMeasure.js';
import { ChatFeed } from './chatFeed.js';
import { SendButton } from './sendButton.js';
import { SHORT_UI_HEIGHT, TIGHT_UI_HEIGHT } from '../../ui/viewport.js';
import { LETTER_LAYOUTS } from '../keyboard/layouts.js';
import { t, currentLanguage } from '../../i18n/index.js';

export const MAX_LINES = 100;
export const MAX_LENGTH = 200;
export const CHAT_WIDTH = 320;
export const LOG_HEIGHT = 110;
export const STICK_RESERVE = 200;
const GAP = 4;
const LOG_PAD_X = 6;
const LOG_PAD_Y = 4;
const NEAR_BOTTOM = 24;
const NBSP = ' ';
const safe = { x: 0, y: 0, w: 0, h: 0 };

const SENDER = textStyle({ size: metrics.fsSm, color: palette.gold, bold: true });
const BODY = textStyle({ size: metrics.fsSm, color: palette.text });

/** The chat visibility rule of the DOM HUD: 'hidden' on short windows, and on tight ones while the stick is shown. */
export function chatMode(uiH, withStick) {
    if (uiH < SHORT_UI_HEIGHT) return 'hidden';
    if (withStick && uiH < TIGHT_UI_HEIGHT) return 'hidden';
    return 'full';
}

/** Whether a physical Enter aimed at `target` should pull the focus into the chat input (not while typing in a DOM field). */
export function enterShouldFocusChat(target) {
    const tag = target && target.tagName ? String(target.tagName).toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return false;
    return !(target && target.isContentEditable);
}

/** Number of no-break spaces that is at least `width` UI px wide (the text of a line starts after the name; the rest of the lines wrap under it). */
export function indentFor(width, spaceWidth) {
    return spaceWidth > 0 ? Math.max(1, Math.ceil(width / spaceWidth)) : 1;
}

/** One log row: "Name:" (bold gold label) laid over the first line of the message text, which is indented by no-break spaces and wraps at the row width. */
export class ChatLine extends Widget {
    constructor(sender, text, width) {
        super({ w: width, name: 'ChatLine' });
        this.sender = String(sender ?? '');
        this.text = String(text ?? '');
        this.senderLabel = new Label({ text: `${this.sender}:`, style: SENDER, maxW: Math.max(40, width * 0.5), maxLines: 1 });
        this.bodyLabel = new Label({ text: this.text, style: BODY, maxW: width, maxLines: 0 });
        this.add(this.bodyLabel, this.senderLabel);
        this.setWidth(width);
    }

    setWidth(width) {
        const cap = Math.max(40, width * 0.5);
        this.senderLabel.setMaxWidth(cap, 1);
        const indent = indentFor(this.senderLabel.w + 3, measureTextUi(NBSP, BODY));
        this.bodyLabel.setMaxWidth(width, 0);
        this.bodyLabel.setText(NBSP.repeat(indent) + this.text);
        this.senderLabel.place(0, 0, this.senderLabel.w, this.senderLabel.h);
        this.bodyLabel.place(0, 0, this.bodyLabel.w, this.bodyLabel.h);
        this.setSize(width, Math.max(this.senderLabel.h, this.bodyLabel.h));
    }

    onRescale() {
        this.setWidth(this.w);
    }
}

export class Chat extends Widget {
    /**
     * @param {object} o
     * @param {{chat: import('../../model/chatModel.js').ChatModel, controls?: object}} o.state
     * @param {{sendChatMessage: Function}} [o.commands]
     * @param {() => boolean} [o.isActive]  false while the HUD is not in the game (login): the physical Enter does nothing
     * @param {Document} [o.doc]
     * @param {number} [o.reserveBelow]  fixed room under the chat; default follows the stick
     * @param {boolean} [o.slotted]  lives in a HUD slot (see the header): top-left of its parent, no own placement
     */
    constructor(o = {}) {
        super({ name: 'Chat', ...o, w: o.w || CHAT_WIDTH, anchor: undefined });
        this.state = o.state;
        this.commands = o.commands || null;
        this.isActive = o.isActive || (() => true);
        this.mode = 'full';
        this._reserve = o.reserveBelow === undefined ? null : o.reserveBelow;
        this.slotted = Boolean(o.slotted);
        this._lift = 0;
        this._stickToBottom = true;
        this._offs = [];
        /** The portrait rects ({bar, feed, history}, in this widget's coordinates) or null in the landscape arrangement. */
        this._pr = null;
        this._padTop = LOG_PAD_Y;
        this.composing = false;
        /** Set by the integration: called with true / false when composing starts / ends. */
        this.onCompose = null;
        this.logPanel = new Panel({ style: 'log', w: this.w, h: LOG_HEIGHT });
        this.log = new ScrollView({ w: this.w, h: LOG_HEIGHT, gap: 1, padding: { l: LOG_PAD_X, r: LOG_PAD_X, t: LOG_PAD_Y, b: LOG_PAD_Y } });
        this.input = new TextField({ kind: 'chat', placeholder: t('chat.placeholder_enter'), locale: this._locale(), onSubmit: (text) => this._send(text) });
        this.feed = new ChatFeed({ w: 200, h: 120 });
        this.feed.visible = false;
        this.send = new SendButton({ onTap: () => this.input.submit() });
        this.send.visible = false;
        this.input.onChange = () => this._syncSend();
        this.add(this.logPanel, this.log, this.input, this.feed, this.send);
        this._layoutInner();
        this._bindState();
        this._bindInput(o.doc === undefined ? globalThis.document : o.doc);
        this._sync();
    }

    _locale() {
        // The typing layout the on-screen keyboard opens with follows the interface language (a layout the keyboard has, else English).
        const lang = currentLanguage();
        return LETTER_LAYOUTS.includes(lang) ? lang : 'en';
    }

    // ---- messages ---------------------------------------------------------------------------------------------------------------------

    get lineWidth() { return Math.max(0, (this._pr ? this._pr.history.w : this.w) - LOG_PAD_X * 2); }

    addMessage(msg) {
        const near = this.log.maxOffset - this.log.offset < NEAR_BOTTOM;
        const items = this.log.content.children;
        this.log.addItem(new ChatLine(msg.senderName, msg.text, this.lineWidth));
        this.feed.addMessage(msg);
        this._fitHistory();
        while (items.length > MAX_LINES) {
            const first = items[0];
            this.log.content.remove(first, true);
            if (!near) this.log.scrollBy(-(first.h + 1));
        }
        if (near) {
            this._stickToBottom = true;
            this.requestUpdate();
        }
    }

    clear() {
        this.log.clearItems(true);
        this.feed.clear();
    }

    _bindState() {
        const st = this.state;
        if (!st || !st.chat) return;
        this._offs.push(st.chat.on('message_added', (m) => this.addMessage(m)), st.chat.on('cleared', () => this.clear()));
        for (const m of st.chat.messages.slice(-MAX_LINES)) this.addMessage(m);
        this.feed.clear(); // the history of an earlier session is for the sheet, not for the floating feed
        this._stickToBottom = true;
        if (st.controls && st.controls.on) this._offs.push(st.controls.on('scheme_changed', () => this._sync()));
    }

    /** The send button shows while composing (portrait) and is dim until something is typed. */
    _syncSend() {
        const on = Boolean(this._pr) && this.composing;
        this.send.visible = on;
        this.send.setEnabled(this.input.getText().trim() !== '');
    }

    _send(text) {
        const t = String(text ?? '').trim().slice(0, MAX_LENGTH);
        this.input.setText('');
        if (t !== '' && this.commands) this.commands.sendChatMessage(t);
    }

    // ---- focus ------------------------------------------------------------------------------------------------------------------------

    focusInput() {
        if (this.mode === 'hidden') return;
        this.input.focus({ osk: false });
    }

    _bindInput(doc) {
        const gui = ctx.gui;
        if (doc && doc.addEventListener) {
            const onKey = (e) => {
                if (e.key !== 'Enter' || e.repeat || !this.isActive() || this.mode === 'hidden' || !this.isAttached()) return;
                if (gui && ((gui.focus && gui.focus.isTyping()) || (gui.modal && gui.modal.isOpen))) return;
                if (!enterShouldFocusChat(e.target)) return;
                e.preventDefault();
                this.focusInput();
            };
            doc.addEventListener('keydown', onKey);
            this._offs.push(() => doc.removeEventListener('keydown', onKey));
        }
        if (gui && gui.events) {
            this._offs.push(gui.events.on('resize', () => this._sync()));
            this._offs.push(gui.events.on('keyboard', (h, kb) => this._onKeyboard(h, kb)));
        }
        if (gui && gui.focus) this._offs.push(gui.focus.on('change', () => this._syncCompose()));
    }

    _onKeyboard(h, kb) {
        if (this.slotted) return;
        const lift = h > 0 && kb && kb.field === this.input ? h : 0;
        if (lift === this._lift) return;
        this._lift = lift;
        this._place();
    }

    // ---- layout -----------------------------------------------------------------------------------------------------------------------

    setReserveBelow(px) {
        this._reserve = px;
        this._place();
        return this;
    }

    _withStick() {
        const c = this.state && this.state.controls;
        return Boolean(c && c.isJoystick && c.isJoystick());
    }

    /** Re-evaluates the short / tight rule and the width; moves the chat. */
    _sync() {
        const g = ctx.gui;
        // In the HUD (slotted) the chat is the bar + feed (the hud places them by rects): it is never dropped for lack of height.
        const mode = g && !this.slotted ? (g.portrait ? 'full' : chatMode(g.size.uiH, this._withStick())) : 'full';
        if (mode !== this.mode) {
            this.mode = mode;
            if (mode === 'hidden') this.input.blur();
            this.visible = mode !== 'hidden';
        }
        if (g && !this._pr) {
            safeRect(g.size, safe);
            const w = Math.max(80, Math.min(CHAT_WIDTH, safe.w - metrics.pad * 2));
            if (w !== this.w) this.setSize(w, this.h);
        }
        this._place();
    }

    _place() {
        if (this.slotted) {
            this.setAnchor('top-left');
            return;
        }
        const stick = this._reserve === null ? (this._withStick() ? STICK_RESERVE : 0) : this._reserve;
        const dy = this._lift > 0 ? this._lift + GAP : metrics.pad + stick;
        this.setAnchor('bottom-left', { to: 'safe', dx: metrics.pad, dy });
    }

    /**
     * Portrait: takes the rects of the bar, the floating feed and the history sheet (this widget's coordinates; null goes back to the landscape
     * arrangement) and the size of the box they live in.
     */
    layoutPortrait(rects, w, h) {
        const was = this._pr;
        this._pr = rects;
        if (!rects) {
            if (was) this._leavePortrait();
            return;
        }
        if (!was) this._enterPortrait();
        if (w !== this.w || h !== this.h) this.setSize(w, h);
        this.feed.setBox(rects.feed.w, rects.feed.h);
        this._layoutInner();
        if (!was || was.history.w !== rects.history.w) {
            const lw = this.lineWidth;
            for (const l of this.log.content.children) if (l.w !== lw) l.setWidth(lw);
        }
    }

    /** Portrait: a short history sits at the BOTTOM of the sheet (like a messenger), so the padding above the rows takes up what they leave free. */
    _fitHistory() {
        if (!this._pr) return;
        const rows = this.log.content.children;
        let h = 0;
        for (const l of rows) h += l.h;
        h += Math.max(0, rows.length - 1);
        const top = LOG_PAD_Y + Math.max(0, this._pr.history.h - h - LOG_PAD_Y * 2 - 2); // 2 px slack: filling the sheet exactly would turn the scroll clip on
        if (top !== this._padTop) {
            this._padTop = top;
            this.log.content.configure({ padding: { l: LOG_PAD_X, r: LOG_PAD_X, t: top, b: LOG_PAD_Y } });
        }
    }

    _enterPortrait() {
        this.input.styles = { idle: 'pillField', focus: 'pillFieldFocus' };
        this.input.padX = 14;
        this.input.keyboardPreview = false; // the bar itself rides above the keys: no second echo row
        this.input.panel.setStyle(this.input.isFocused ? 'pillFieldFocus' : 'pillField');
        this.input.setPlaceholder(t('chat.placeholder_portrait'));
        this.feed.visible = !this.composing;
        this.logPanel.visible = this.composing;
        this.log.visible = this.composing;
        this._syncCompose();
    }

    _leavePortrait() {
        this.input.styles = { idle: 'field', focus: 'fieldFocus' };
        this.input.padX = 8;
        this.input.padR = -1;
        this.input.onResize();
        this.input.keyboardPreview = true;
        this.send.visible = false;
        this.input.panel.setStyle(this.input.isFocused ? 'fieldFocus' : 'field');
        this.input.setPlaceholder(t('chat.placeholder_enter'));
        this.feed.visible = false;
        this.logPanel.visible = true;
        this.log.visible = true;
        this._padTop = LOG_PAD_Y;
        this.log.content.configure({ padding: { l: LOG_PAD_X, r: LOG_PAD_X, t: LOG_PAD_Y, b: LOG_PAD_Y } });
        this._setComposing(false);
        this.setSize(Math.min(CHAT_WIDTH, this.w), LOG_HEIGHT + GAP + this.input.h);
    }

    _syncCompose() {
        const on = Boolean(this._pr) && this.isAttached() && Boolean(ctx.gui && ctx.gui.focus && ctx.gui.focus.current === this.input);
        this._setComposing(on);
    }

    _setComposing(on) {
        if (on === this.composing) return;
        this.composing = on;
        if (this._pr) {
            this.feed.visible = !on;
            this.logPanel.visible = on;
            this.log.visible = on;
            if (on) { this._stickToBottom = true; this.requestUpdate(); }
            this._layoutInner();
        }
        if (this.onCompose) this.onCompose(on);
    }

    _layoutInner() {
        if (this._pr) {
            const { bar, feed, history } = this._pr;
            this.input.place(bar.x, bar.y, bar.w, bar.h);
            this.feed.place(feed.x, feed.y, feed.w, feed.h);
            this.logPanel.place(history.x, history.y, history.w, history.h);
            this.log.place(history.x, history.y, history.w, history.h);
            const sz = bar.h - 8;
            this.send.place(bar.x + bar.w - sz - 4, bar.y + 4, sz, sz);
            if (this.input.padR !== sz + 10) { this.input.padR = sz + 10; this.input.onResize(); }
            this._syncSend();
            this._fitHistory();
            return;
        }
        const inputH = this.input.h;
        const h = LOG_HEIGHT + GAP + inputH;
        this.logPanel.place(0, 0, this.w, LOG_HEIGHT);
        this.log.place(0, 0, this.w, LOG_HEIGHT);
        this.input.place(0, LOG_HEIGHT + GAP, this.w, inputH);
        if (h !== this.h) this.h = h;
    }

    onResize() {
        this._layoutInner();
        const lw = this.lineWidth;
        for (const l of this.log.content.children) if (l.w !== lw) l.setWidth(lw);
    }

    onArrange() {
        this._layoutInner();
        this.arrangeAnchored();
    }

    onRescale() {
        this._layoutInner();
    }

    // ---- frame ------------------------------------------------------------------------------------------------------------------------

    onUpdate() {
        // The log's layout has run (the gui flushes before the active list): the newest row exists, scroll to it.
        if (this._stickToBottom) {
            this._stickToBottom = false;
            this.log.scrollTo(this.log.maxOffset);
        }
        return false;
    }

    onDestroy() {
        for (const off of this._offs) off();
        this._offs.length = 0;
    }
}

export function createChat(o) {
    return new Chat(o);
}
