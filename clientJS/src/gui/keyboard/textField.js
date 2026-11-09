// TextField: a one-line input drawn in the canvas (Panel + TextLine). A tap focuses it and opens the on-screen keyboard (keyboard.js) with the
// layout / limits of its kind; a PHYSICAL keyboard works too (the gui focus feeds keydown to onKey): printable keys incl. Cyrillic, Backspace /
// Delete, arrows, Home / End, Enter submits, Tab hops to `next`, Ctrl+V pastes when the browser lets us read the clipboard (never required).
//
//   new TextField({ kind: 'chat'|'email'|'password'|'name'|'search', w, h, placeholder, text, maxLength, locale,
//                   onSubmit(text, field), onChange(text, field), next: TextField, osk: true, styles: { idle, focus }, padX, ...Widget options })
//   `styles` swaps the panel looks (default 'field' / 'fieldFocus'; the portrait chat bar uses the rounded pillField ones), `padX` the text inset
//   field.getText() / setText(s)       field.focus({ osk }) / blur() / isFocused        field.editor (editing.js)
//   field.setPlaceholder(s)            field.onSubmit = fn   field.onChange = fn   field.next = otherField
// Submit (Enter key or the keyboard's Enter) calls onSubmit(text, field); afterwards the field gives the focus to `next` (when set) or lets go
// of it (the keyboard slides away). Return false from onSubmit to keep the focus (a rejected message).
// Height: omitted = the 40 CSS px tap target; the width comes from w or an anchor. The editor, not the label, holds the text.

import { Widget } from '../core/widget.js';
import { Panel } from '../render/panel.js';
import { ctx } from '../core/context.js';
import { tapSize } from '../core/theme.js';
import { createEditor } from './editing.js';
import { fieldDefaults } from './layouts.js';
import { TextLine } from './textLine.js';
import { ensureKeyboard } from './keyboard.js';

const PAD_X = 8;

/** Whether a keydown is a character to type: one code point, no Ctrl / Alt / Meta (AltGr arrives as Ctrl+Alt: allowed together). */
export function printableKey(e) {
    if (!e.key) return false;
    if ((e.ctrl || e.alt) && !(e.ctrl && e.alt)) return false;
    return Array.from(e.key).length === 1;
}

export class TextField extends Widget {
    constructor(o = {}) {
        super({ ...o, interactive: true });
        const base = fieldDefaults(o.kind || 'chat', { locale: o.locale || 'en' });
        this.kind = o.kind || 'chat';
        this.defaults = { ...base, maxLength: o.maxLength ?? base.maxLength, masked: o.masked ?? base.masked, filter: o.filter ?? base.filter };
        this.editor = createEditor({ text: o.text || '', maxLength: this.defaults.maxLength, filter: this.defaults.filter, masked: this.defaults.masked });
        this.placeholder = o.placeholder || '';
        this.onSubmit = o.onSubmit || null;
        this.onChange = o.onChange || null;
        this.next = o.next || null;
        /** Whether focusing by a tap opens the on-screen keyboard (focus({osk: false}) opens none, e.g. a physical Enter on a desktop). */
        this.osk = o.osk !== false;
        /** false: the on-screen keyboard has no echo row for this field (it is visible above the keys itself, like the portrait chat bar). */
        this.keyboardPreview = o.keyboardPreview !== false;
        this.wantsOsk = false;
        this._autoH = !(o.h > 0);
        if (this._autoH) this.h = Math.round(tapSize());
        this.styles = { idle: 'field', focus: 'fieldFocus', ...(o.styles || {}) };
        this.padX = o.padX ?? PAD_X;
        /** The inset on the right (a widget drawn over the end of the field, e.g. a send button); default = padX. */
        this.padR = o.padR ?? -1;
        this.panel = new Panel({ style: this.styles.idle, w: this.w, h: this.h });
        this.line = new TextLine({ placeholder: this.placeholder });
        this.add(this.panel, this.line);
        this._last = this.editor.getText();
        this._offEdit = this.editor.onChange((text) => this._edited(text));
        this.line.bind(this.editor);
        this._layoutInner();
    }

    // ---- text -------------------------------------------------------------------------------------------------------------------------

    getText() { return this.editor.getText(); }

    setText(s) {
        this.editor.setText(s);
        return this;
    }

    setPlaceholder(s) {
        this.placeholder = s || '';
        this.line.setPlaceholder(this.placeholder);
        return this;
    }

    _edited(text) {
        if (text === this._last) return; // a caret move only
        this._last = text;
        if (this.onChange) this.onChange(text, this);
    }

    // ---- focus ------------------------------------------------------------------------------------------------------------------------

    get isFocused() { return Boolean(ctx.gui && ctx.gui.focus && ctx.gui.focus.current === this); }

    /** Takes the keyboard focus; `osk: false` skips the on-screen keyboard (physical keyboard only). */
    focus({ osk = this.osk } = {}) {
        const gui = ctx.gui;
        if (!gui || !gui.focus) return this;
        this.wantsOsk = Boolean(osk);
        gui.focus.set(this);
        if (this.wantsOsk) {
            const kb = ensureKeyboard(gui);
            if (kb.field !== this || !kb.isOpen) kb.open(this);
        }
        return this;
    }

    blur() {
        const gui = ctx.gui;
        if (gui && gui.focus && gui.focus.current === this) gui.focus.clear();
        return this;
    }

    onFocus() {
        this.panel.setStyle(this.styles.focus);
        this.line.setActive(true);
    }

    onBlur() {
        this.panel.setStyle(this.styles.idle);
        this.line.setActive(false);
        this.wantsOsk = false;
    }

    /** Enter (physical or the keyboard's): onSubmit, then the focus moves on / is released. */
    submit() {
        const keep = this.onSubmit ? this.onSubmit(this.editor.getText(), this) === false : false;
        if (keep || !this.isFocused) return;
        const next = this.next;
        if (next && !next.destroyed && next.isAttached()) next.focus({ osk: this.wantsOsk });
        else this.blur();
    }

    // ---- physical keyboard --------------------------------------------------------------------------------------------------------------

    onKey(e) {
        const ed = this.editor;
        const now = ctx.now();
        switch (e.key) {
            case 'Backspace': ed.backspace(); return true;
            case 'Delete': ed.deleteForward(); return true;
            case 'ArrowLeft': ed.moveCaret(-1); return true;
            case 'ArrowRight': ed.moveCaret(1); return true;
            case 'Home': ed.moveCaret('home'); return true;
            case 'End': ed.moveCaret('end'); return true;
            case 'Enter': this.submit(); return true;
            case 'Tab': {
                const next = this.next;
                if (!next) return false;
                next.focus({ osk: this.wantsOsk });
                return true;
            }
            default: break;
        }
        if (e.ctrl && (e.key === 'v' || e.key === 'V')) { this._paste(); return true; }
        if (e.ctrl && !e.alt) return false; // other shortcuts are none of the field's business
        if (printableKey(e)) { ed.insert(e.key, now); return true; }
        return false;
    }

    /** Ctrl+V: reads the clipboard if the browser allows it; silently nothing otherwise. */
    _paste() {
        const nav = globalThis.navigator;
        if (!nav || !nav.clipboard || !nav.clipboard.readText) return;
        let p;
        try { p = nav.clipboard.readText(); } catch { return; }
        if (p && p.then) p.then((t) => { if (!this.destroyed && this.isFocused && t) this.editor.insert(t.replace(/\s*\r?\n\s*/g, ' ')); }, () => {});
    }

    // ---- pointer ----------------------------------------------------------------------------------------------------------------------

    onPointerDown(e) { return true; }

    onTap(e) {
        const wasFocused = this.isFocused;
        this.focus({ osk: true });
        if (wasFocused) {
            // A tap inside the text of a focused field places the caret.
            const idx = this.line.caretIndexAt(e.lx - this.padX);
            this.editor.moveCaret(idx - this.editor.caret);
        }
    }

    // ---- layout -----------------------------------------------------------------------------------------------------------------------

    _layoutInner() {
        this.panel.place(0, 0, this.w, this.h);
        this.line.place(this.padX, 0, Math.max(0, this.w - this.padX - (this.padR >= 0 ? this.padR : this.padX)), this.h);
        this.hitPad = Math.max(0, (tapSize() - this.h) / 2);
    }

    onResize() { this._layoutInner(); }

    onRescale() {
        if (this._autoH) {
            const h = Math.round(tapSize());
            if (h !== this.h) { this.h = h; this.invalidate(); }
        }
        this._layoutInner();
    }

    onDestroy() {
        if (this.isFocused) this.blur();
        if (this._offEdit) this._offEdit();
        this._offEdit = null;
    }
}
