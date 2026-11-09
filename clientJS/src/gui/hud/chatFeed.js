// ChatFeed: the floating chat of the portrait HUD (the TikTok live-stream look). Each new message pops in at the bottom of the feed as a small rounded
// bubble, the older ones move up, and every bubble fades out by itself some seconds after it came. It never takes a pointer (a tap goes through to the
// world), keeps at most MAX_ROWS bubbles, and holds no history: the whole history is the chat sheet that opens while typing (hud/chat.js).
//
//   const feed = new ChatFeed({ w });       feed.addMessage({ senderName, text })       feed.setBox(w, h)   the bubbles stack from the bottom of the box
//   feed.rows                               the live bubbles, oldest first (tests)       feed.clear()
// Timing (ms): a bubble fades in over FADE_IN_MS, stays at full strength until LIFE_MS - FADE_OUT_MS, then fades out and is removed at LIFE_MS.

import { Widget } from '../core/widget.js';
import { Panel } from '../render/panel.js';
import { ChatLine } from './chat.js';

export const MAX_ROWS = 6;
export const LIFE_MS = 9000;
export const FADE_IN_MS = 180;
export const FADE_OUT_MS = 2500;
const PAD_X = 7;
const PAD_Y = 3;
const GAP = 3;

/** The alpha of a bubble of age `ageMs` (pure: the fade rule). */
export function bubbleAlpha(ageMs) {
    if (ageMs >= LIFE_MS) return 0;
    if (ageMs < FADE_IN_MS) return Math.max(0, ageMs / FADE_IN_MS);
    const fadeStart = LIFE_MS - FADE_OUT_MS;
    return ageMs <= fadeStart ? 1 : 1 - (ageMs - fadeStart) / FADE_OUT_MS;
}

class Bubble extends Widget {
    constructor(sender, text, width) {
        super({ name: 'ChatBubble' });
        this.age = 0;
        this.back = new Panel({ style: 'chatBubble' });
        this.line = new ChatLine(sender, text, Math.max(40, width - PAD_X * 2));
        this.add(this.back, this.line);
        this.fit(width);
        this.alpha = 0;
    }

    /** Re-wraps the text to the feed width and sizes the bubble around it (as wide as the text, no wider than the feed). */
    fit(width) {
        const inner = Math.max(40, width - PAD_X * 2);
        if (this.line.w !== inner) this.line.setWidth(inner);
        const textW = Math.max(this.line.bodyLabel.w, this.line.senderLabel.w);
        this.setSize(Math.min(width, Math.ceil(textW + PAD_X * 2)), this.line.h + PAD_Y * 2);
        this.back.place(0, 0, this.w, this.h);
        this.line.place(PAD_X, PAD_Y, this.line.w, this.line.h);
    }

    onRescale() {
        this.fit(this.maxWidth || this.w);
    }
}

export class ChatFeed extends Widget {
    constructor(o = {}) {
        super({ name: 'ChatFeed', w: o.w || 220, h: o.h || 120, visible: true });
        this.rows = [];
    }

    /** Sets the box the bubbles live in: the width they wrap at and the height they may stack up to. */
    setBox(w, h) {
        if (w === this.w && h === this.h) return this;
        const widthChanged = w !== this.w;
        this.setSize(w, h);
        if (widthChanged) for (const r of this.rows) { r.maxWidth = w; r.fit(w); }
        this._stack();
        return this;
    }

    addMessage(msg) {
        const row = new Bubble(msg.senderName, msg.text, this.w);
        row.maxWidth = this.w;
        this.add(row);
        this.rows.push(row);
        while (this.rows.length > MAX_ROWS) this._drop(this.rows[0]);
        this._stack();
        this.requestUpdate();
    }

    clear() {
        while (this.rows.length) this._drop(this.rows[0]);
    }

    _drop(row) {
        const i = this.rows.indexOf(row);
        if (i >= 0) this.rows.splice(i, 1);
        this.remove(row, true);
    }

    /** Bottom-up stack: the newest bubble rests on the bottom edge; one that no longer fits under the top edge is dropped. */
    _stack() {
        let y = this.h;
        for (let i = this.rows.length - 1; i >= 0; i--) {
            const r = this.rows[i];
            y -= r.h;
            r.setPos(0, y);
            y -= GAP;
        }
        while (this.rows.length > 1 && this.rows[0].y < 0) this._drop(this.rows[0]);
        this._markDirty();
    }

    onUpdate(dtMs) {
        let removed = false;
        for (const r of [...this.rows]) {
            r.age += dtMs;
            if (r.age >= LIFE_MS) { this._drop(r); removed = true; continue; }
            r.alpha = bubbleAlpha(r.age);
        }
        if (removed) this._stack();
        this._markDirty();
        return this.rows.length > 0;
    }
}
