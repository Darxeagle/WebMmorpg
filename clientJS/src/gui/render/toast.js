// Toast: short messages that fade out, and the single "notice" pill.
//
//   gui.toast('Not enough mana', { kind: 'error' | 'info', ms: 1500 })     stacked bottom-centre of the safe area (up to MAX_TOASTS at once)
//   gui.notice('Reconnecting...')   gui.notice('')                          one centred message that stays until cleared
//   gui.toasts.setBottomOffset(px)                                           how far above the safe-area bottom the stack sits (the hotbar's height)
// Pooled: a fixed set of Toast widgets is recycled (the oldest is reused when all are busy); a message already on screen only restarts its timer.

import { Widget } from '../core/widget.js';
import { Panel } from './panel.js';
import { Label } from './label.js';
import { palette, textStyle, metrics } from '../core/theme.js';
import { safeRect } from '../core/layout.js';
import { ctx } from '../core/context.js';

export const MAX_TOASTS = 3;
export const DEFAULT_MS = 1500;
const FADE_MS = 300;
const PAD_X = 10;
const PAD_Y = 4;
const GAP = 4;
const ERROR_TEXT = textStyle({ size: metrics.fs, color: palette.toastText });
const INFO_TEXT = textStyle({ size: metrics.fs, color: palette.textHud });
const NOTICE_TEXT = textStyle({ size: metrics.fs, color: palette.textDim, align: 'center' });
const safeTmp = { x: 0, y: 0, w: 0, h: 0 };

export class Toast extends Widget {
    constructor() {
        super({ visible: false, name: 'Toast' });
        this.panel = new Panel({ style: 'toast' });
        this.label = new Label({ text: '', style: ERROR_TEXT, maxW: 300 });
        this.add(this.panel, this.label);
        this.left = 0;
        this.total = 0;
        this.text = '';
    }

    /** Shows `text` for `ms`; kind 'error' (red) or 'info' (dark). */
    start(text, ms, kind) {
        this.text = text;
        this.left = ms;
        this.total = ms;
        const err = kind !== 'info';
        this.panel.setStyle(err ? 'toast' : 'hud');
        this.label.setStyle({ color: (err ? ERROR_TEXT : INFO_TEXT).color });
        this.label.setText(text);
        this.place(this.x, this.y, this.label.w + PAD_X * 2, this.label.h + PAD_Y * 2);
        this.panel.place(0, 0, this.w, this.h);
        this.label.place(PAD_X, PAD_Y, this.label.w, this.label.h);
        this.alpha = 1;
        this.visible = true;
        this.requestUpdate();
    }

    onUpdate(dtMs) {
        if (!this.visible) return false;
        this.left -= dtMs;
        if (this.left <= 0) { this.visible = false; this.text = ''; this.invalidate(); return false; }
        this.alpha = this.left < FADE_MS ? this.left / FADE_MS : 1;
        return true;
    }
}

/** The toast stack + the notice pill, as one full-size non-interactive widget in the overlay layer. */
export class ToastLayer extends Widget {
    constructor() {
        super({ name: 'ToastLayer' });
        this.toasts = [];
        for (let i = 0; i < MAX_TOASTS; i++) {
            const t = new Toast();
            this.toasts.push(t);
            this.add(t);
        }
        this.noticePanel = new Panel({ style: 'hud' });
        this.noticeLabel = new Label({ text: '', style: NOTICE_TEXT, maxW: 360 });
        this.noticeBox = new Widget({ visible: false });
        this.noticeBox.add(this.noticePanel, this.noticeLabel);
        this.add(this.noticeBox);
        this.bottomOffset = 80;
        this.setAnchor('fill');
    }

    setBottomOffset(px) {
        this.bottomOffset = px;
        this.invalidate();
    }

    /** Shows a toast; the same text already visible only gets its timer restarted. */
    show(text, ms = DEFAULT_MS, kind = 'error') {
        if (!text) return;
        let slot = null;
        let oldest = this.toasts[0];
        for (const t of this.toasts) {
            if (t.visible && t.text === text) { slot = t; break; }
            if (!t.visible && !slot) slot = t;
            if (t.visible && t.left < oldest.left) oldest = t;
        }
        if (!slot) slot = oldest;
        slot.start(text, ms, kind);
        this.invalidate();
    }

    setNotice(text) {
        const on = Boolean(text);
        this.noticeLabel.setText(on ? text : '');
        this.noticeBox.visible = on;
        this.invalidate();
    }

    onArrange() {
        // Toasts stack upwards from the bottom of the safe area; the notice sits at 40 % of the height.
        const safe = this.safe();
        let y = safe.y + safe.h - this.bottomOffset;
        for (const t of this.toasts) {
            if (!t.visible) continue;
            y -= t.h;
            t.place(Math.round(safe.x + (safe.w - t.w) / 2), Math.round(y), t.w, t.h);
            y -= GAP;
        }
        if (this.noticeBox.visible) {
            const w = this.noticeLabel.w + 36;
            const h = this.noticeLabel.h + 20;
            this.noticeBox.place(Math.round((this.w - w) / 2), Math.round(this.h * 0.4 - h / 2), w, h);
            this.noticePanel.place(0, 0, w, h);
            this.noticeLabel.place(18, 10, this.noticeLabel.w, this.noticeLabel.h);
        }
    }

    safe() {
        const g = ctx.gui;
        if (g) return safeRect(g.size, safeTmp);
        safeTmp.x = 0;
        safeTmp.y = 0;
        safeTmp.w = this.w;
        safeTmp.h = this.h;
        return safeTmp;
    }
}
