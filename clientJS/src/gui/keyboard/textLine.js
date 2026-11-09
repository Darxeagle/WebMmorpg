// TextLine: ONE line of editable text with a blinking caret, drawn from an editing.js editor. Shared by TextField (the field in a form / the chat
// input) and by the on-screen keyboard's preview row. It owns no input: whoever binds it feeds the editor.
//
//   line.bind(editor)         show an editor (re-draws on every editor change); bind(null) detaches
//   line.setPlaceholder(s)    greyed text while the field is empty
//   line.setActive(bool)      caret on / blinking (the owner has the keyboard focus)
//   line.refresh()            re-draws now (the size or the gui scale changed)
//   line.caretIndexAt(x)      the caret index nearest to x (line space), for tap-to-place
// Masked editors draw bullets, the newest character stays visible for REVEAL_MS (like a phone). A text longer than the box scrolls so the caret
// stays inside it (textView.js). The label is re-rasterised only when the visible string changes; the blink is two visibility flips per second.

import { Widget } from '../core/widget.js';
import { Label } from '../render/label.js';
import { Rect } from '../render/rect.js';
import { ctx } from '../core/context.js';
import { palette, textStyle } from '../core/theme.js';
import { visibleWindow, indexAtX } from './textView.js';
import { measurer } from './textMeasure.js';

export const BLINK_MS = 530;
export const REVEAL_MS = 700;
export const CARET_W = 2;
export const TEXT_STYLE = textStyle({ size: 14, color: palette.text });
const HINT_STYLE = textStyle({ size: 14, color: palette.inputPlaceholder });
const measure = measurer(TEXT_STYLE);

export class TextLine extends Widget {
    constructor(o = {}) {
        super(o);
        this.editor = null;
        this.active = false;
        this._off = null;
        this._start = 0;
        this._chars = [];
        this._blink = 0;
        this._caretOn = true;
        this._revealAt = 0;
        this.label = new Label({ text: '', style: TEXT_STYLE });
        this.hint = new Label({ text: o.placeholder || '', style: HINT_STYLE });
        this.caret = new Rect({ color: palette.goldHot, w: CARET_W, h: 16 });
        this.caret.node.visible = false; // blinked through the node only: a widget visibility flip would ask for a layout pass
        this.add(this.hint, this.label, this.caret);
    }

    bind(editor) {
        if (editor === this.editor) { this.refresh(); return this; }
        if (this._off) this._off();
        this._off = null;
        this.editor = editor || null;
        this._start = 0;
        if (editor) this._off = editor.onChange(() => this._onEdit());
        this.refresh();
        return this;
    }

    setPlaceholder(s) {
        this.hint.setText(s || '');
        this.refresh();
        return this;
    }

    setActive(on) {
        on = Boolean(on);
        if (on === this.active) return this;
        this.active = on;
        this._blink = 0;
        this._caretOn = true;
        this._showCaret(on);
        if (on) this.requestUpdate();
        return this;
    }

    get lineHeight() { return Math.ceil(TEXT_STYLE.size * 1.2); }

    _showCaret(on) {
        if (this.caret.node.visible === on) return;
        this.caret.node.visible = on;
        this._markDirty();
    }

    _onEdit() {
        this._blink = 0;
        this._caretOn = true;
        this.refresh();
    }

    refresh() {
        const ed = this.editor;
        const lineH = this.lineHeight;
        const y = Math.max(0, Math.round((this.h - lineH) / 2));
        const display = ed ? ed.getDisplay({ nowMs: ctx.now(), revealMs: REVEAL_MS }) : '';
        const chars = Array.from(display);
        this._chars = chars;
        const caretIdx = ed ? ed.caret : 0;
        const win = visibleWindow(chars, caretIdx, Math.max(0, this.w - CARET_W - 1), measure, this._start);
        this._start = win.start;
        this.label.setText(win.text);
        this.label.place(0, y, this.label.w, this.label.h);
        this.hint.visible = chars.length === 0 && this.hint.text !== '';
        this.hint.place(0, y, this.hint.w, this.hint.h);
        this.caret.place(Math.round(win.caretX), y, CARET_W, lineH);
        this._showCaret(this.active && this._caretOn);
        const until = ed ? ed.revealUntil(REVEAL_MS) : null;
        this._revealAt = until !== null && ctx.now() < until ? until : 0;
        if (this._revealAt) this.requestUpdate();
        this._markDirty();
    }

    /** The caret index nearest to `x` (this widget's space) for the text as drawn now. */
    caretIndexAt(x) {
        return indexAtX(this._chars, this._start, x, measure);
    }

    onUpdate(dtMs) {
        let keep = false;
        if (this.active) {
            this._blink += dtMs;
            if (this._blink >= BLINK_MS) {
                this._blink %= BLINK_MS;
                this._caretOn = !this._caretOn;
                this._showCaret(this._caretOn);
            }
            keep = true;
        }
        if (this._revealAt) {
            if (ctx.now() >= this._revealAt) this.refresh();
            else keep = true;
        }
        return keep;
    }

    onResize() { this.refresh(); }
    onRescale() { this.refresh(); }

    onDestroy() {
        if (this._off) this._off();
        this._off = null;
        this.editor = null;
    }
}
