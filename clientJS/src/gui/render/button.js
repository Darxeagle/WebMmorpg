// Button: a panel with a label and press / hover / disabled / lit states, tapped with the finger or the mouse.
//
//   new Button({ text, w, h, kind: 'normal'|'primary'|'danger', onTap, lit, enabled, textStyle, pill })
//   `pill` (or button.setPill(bool)): the rounded look of the portrait HUD (panel styles pill / pillHover / pillPressed / pillLit)
//   button.setSlot(bool): the look and size of a hotbar skill slot (a slotSize square, 'slot' / 'slotArmed' panel, small centred two-line text)
//   button.setSquare(bool): a fixed tapSize square (a portrait HUD icon button: the glyph's width does not change the box)
//   button.setText(str)  button.setEnabled(bool)  button.setLit(bool)  button.setOnTap(fn)  button.setKind(kind)
// Size: omit w / h to fit the label (padding 14 x 6 like the DOM .btn, never below the 40 CSS px tap target); give them for a fixed box.
// A fixed box (a given w, a square, a slot) never lets its label run out of it: the label shrinks (down to FIT_MIN UI px), then ends in an ellipsis
// (render/label.js `fitMin`); a language with longer words only makes the text smaller, it never spills over the border.
// `minW` / `minH` (UI px) raise the floor of an auto-sized button (a square icon button: minW = tapSize(), set again in onRescale by the owner).
// setMinSize(w, h) changes the floors later.
// Tap: fires `onTap(e)` ONCE per pointer, on release, when the pointer stayed within the slop and lifts inside the button (or its hit padding).
// A disabled button swallows the pointer without acting. The hit area is grown (hitPad) so it is at least 40 CSS px in each direction.
// Do not assign `button.onTap` yourself: it is the router's hook; pass `onTap` in the options or use setOnTap.

import { Widget } from '../core/widget.js';
import { Panel } from './panel.js';
import { Label } from './label.js';
import { palette, textStyle, tapSize, slotSize, metrics } from '../core/theme.js';
import { ctx } from '../core/context.js';

const PAD_X = 14;
const PAD_Y = 6;
const FIT_PAD = 6; // UI px kept free on each side of a label inside a box of a given width
const FIT_PAD_SQUARE = 3; // the same in a square icon button (its box is only tapSize wide)
const FIT_MIN = 8; // the smallest a label shrinks to inside a fixed box, UI px
const BASE_STYLE = { normal: 'btn', primary: 'btnPrimary', danger: 'btnDanger' };
const PILL_STYLE = { normal: 'pill', hover: 'pillHover', pressed: 'pillPressed', lit: 'pillLit' };
const TEXT_COLOR = { normal: palette.textHud, primary: palette.textHud, danger: palette.dangerText };

export class Button extends Widget {
    constructor(o = {}) {
        super({ ...o, interactive: true });
        this.kind = o.kind || 'normal';
        this.enabled = o.enabled !== false;
        this._lit = Boolean(o.lit);
        this._pressed = false;
        this._hover = false;
        this._pid = -1;
        this._armed = false; // a press happened on this button and its tap has not fired yet
        this._handler = o.onTap || null;
        this._autoW = !(o.w > 0);
        this._autoH = !(o.h > 0);
        this._minW = o.minW || 0; // auto-sized buttons never get narrower / lower than this (UI px): the DOM `.top-bar .btn { min-width: var(--tap) }`
        this._minH = o.minH || 0;
        this._textStyle = o.textStyle || null;
        this._pill = Boolean(o.pill);
        this._slot = false;
        this._square = false;
        this.panel = new Panel({ style: this._pill ? PILL_STYLE.normal : BASE_STYLE[this.kind] || 'btn', w: this.w, h: this.h });
        this.label = new Label({ text: o.text || '', style: this._styleFor() });
        this.add(this.panel, this.label);
        this._refresh();
        this._measureNow();
        this.onResize();
    }

    _styleFor() {
        if (this._textStyle) return this._textStyle;
        const color = !this.enabled ? palette.textHud : this._hover && this.kind !== 'danger' ? palette.textHover : TEXT_COLOR[this.kind] ?? palette.textHud;
        return textStyle({ size: metrics.fsLg, color });
    }

    get lit() { return this._lit; }

    setText(t) {
        this.label.setText(t);
        return this;
    }

    setMinSize(w, h = this._minH) {
        if (w === this._minW && h === this._minH) return this;
        this._minW = w;
        this._minH = h;
        this.invalidate();
        return this;
    }

    setOnTap(fn) {
        this._handler = fn || null;
        return this;
    }

    setEnabled(on) {
        on = Boolean(on);
        if (on === this.enabled) return this;
        this.enabled = on;
        if (!on) { this._pressed = false; this._hover = false; }
        this._refresh();
        return this;
    }

    setLit(on) {
        on = Boolean(on);
        if (on === this._lit) return this;
        this._lit = on;
        this._refresh();
        return this;
    }

    setPill(on) {
        on = Boolean(on);
        if (on === this._pill) return this;
        this._pill = on;
        this._refresh();
        return this;
    }

    setSlot(on) {
        on = Boolean(on);
        if (on === this._slot) return this;
        this._slot = on;
        if (on) {
            this.label.setStyle({ size: 10, align: 'center', lineHeight: 1.05 });
            this._fitLabelTo(slotSize() - 4, 2);
        } else {
            this.label.setStyle({ size: metrics.fsLg, align: 'left', lineHeight: 1.2 });
            this._fitLabelTo(0, 0);
        }
        this._refresh();
        this.invalidate();
        return this;
    }

    setSquare(on) {
        on = Boolean(on);
        if (on === this._square) return this;
        this._square = on;
        this.invalidate();
        return this;
    }

    setKind(kind) {
        if (kind === this.kind) return this;
        this.kind = kind;
        this._refresh();
        return this;
    }

    _refresh() {
        let style = this._pill ? PILL_STYLE.normal : BASE_STYLE[this.kind] || 'btn';
        if (this._slot) style = this._lit || (this._pressed && this.enabled) ? 'slotArmed' : 'slot';
        else if (this._lit) style = this._pill ? PILL_STYLE.lit : 'btnLit';
        else if (this._pressed && this.enabled) style = this._pill ? PILL_STYLE.pressed : 'btnPressed';
        else if (this._hover && this.enabled) style = this._pill ? PILL_STYLE.hover : this.kind === 'danger' ? 'btnDanger' : 'btnHover';
        this.panel.setStyle(style);
        if (!this._textStyle) this.label.setStyle({ color: this._styleFor().color });
        this.alpha = this.enabled ? 1 : 0.45;
    }

    // ---- layout -------------------------------------------------------------------------------------------------------------------------

    /** `room` UI px wide (0 = the box follows the label: nothing to fit) and at most `lines` lines: the label shrinks to fit it. */
    _fitLabelTo(room, lines) {
        if (room > 0) {
            this.label.setMaxWidth(room, lines);
            this.label.setFit(FIT_MIN);
        } else {
            this.label.setFit(0);
            this.label.setMaxWidth(0, 0);
        }
    }

    _measureNow() {
        const box = this._slot ? slotSize() : this._square ? tapSize() : 0;
        if (box > 0) {
            this._fitLabelTo(this._slot ? box - 4 : box - FIT_PAD_SQUARE * 2, this._slot ? 2 : 1);
            if (box !== this.w || box !== this.h) { this.w = box; this.h = box; this.onResize(); }
            return;
        }
        this._fitLabelTo(this._autoW ? 0 : this.w - FIT_PAD * 2, 1);
        const w = this._autoW ? Math.max(this._minW, this.label.w + PAD_X * 2) : this.w;
        const h = this._autoH ? Math.max(tapSize(), this._minH, this.label.h + PAD_Y * 2) : this.h;
        if (w !== this.w || h !== this.h) { this.w = w; this.h = h; this.onResize(); }
    }

    onMeasure() {
        this._measureNow();
    }

    onResize() {
        this.panel.place(0, 0, this.w, this.h);
        this.label.place(Math.round((this.w - this.label.w) / 2), Math.round((this.h - this.label.h) / 2), this.label.w, this.label.h);
        // Reach the 40 CSS px tap target with an invisible margin.
        const need = tapSize();
        this.hitPad = Math.max(0, (need - this.w) / 2, (need - this.h) / 2);
    }

    onArrange() {
        this.label.place(Math.round((this.w - this.label.w) / 2), Math.round((this.h - this.label.h) / 2), this.label.w, this.label.h);
        this.arrangeAnchored();
    }

    onRescale() {
        this.onResize();
    }

    // ---- pointer ------------------------------------------------------------------------------------------------------------------------

    onPointerDown(e) {
        if (e.type === 'mouse' && e.button !== 0) return true; // swallowed, no action
        if (!this.enabled) return true;
        this._pid = e.id;
        this._armed = true;
        this._pressed = true;
        this._refresh();
        return true;
    }

    onPointerMove(e) {
        if (e.id !== this._pid) return;
        const inside = this.contains(e.lx, e.ly);
        if (inside !== this._pressed) { this._pressed = inside; this._refresh(); }
    }

    onPointerUp(e) {
        if (e.id !== this._pid) return;
        this._pid = -1;
        if (this._pressed) { this._pressed = false; this._refresh(); }
    }

    onPointerCancel(e) {
        this._pid = -1;
        this._armed = false;
        if (this._pressed) { this._pressed = false; this._refresh(); }
    }

    onTap(e) {
        if (!this.enabled || (e.type === 'mouse' && e.button !== 0)) return;
        // One tap per press: the router fires onTap once; the armed flag also refuses a replayed tap and a tap that never pressed this button.
        if (!this._armed) return;
        this._armed = false;
        if (this._handler) this._handler(e);
    }

    onEnter(e) {
        if (e.type !== 'mouse') return;
        this._hover = true;
        this._refresh();
    }

    onLeave(e) {
        this._hover = false;
        this._refresh();
    }
}
