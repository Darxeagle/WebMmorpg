// OnScreenKeyboard: our own soft keyboard, drawn in the canvas (D21: a DOM <input> / DOM keyboard above the canvas would hide it in Telegram's
// Android WebView). It docks at the bottom of the safe rect and shows EN / RU letters, digits and two symbol pages (layouts.js), a preview row
// with the edited text and its caret (bullets for passwords), and the keys shift / caps, language, ?123, backspace (auto-repeat), space, enter, close.
//
//   const kb = createKeyboard(gui)      or  ensureKeyboard(gui)   (TextField does it on first focus)  -> also sets gui.keyboard
//   gui.keyboard.open(field)            a TextField (keyboard/textField.js) or any object { editor, defaults, placeholder, submit(), blur(), isFocused }
//   gui.keyboard.close([{blur}])        slides away; blurs the field unless { blur: false }
//   kb.isOpen   kb.height               UI px the keyboard covers above the bottom of the safe rect (0 when closed): the HUD lifts the chat by it
//   kb.coverTop                         y (root UI px) of its top edge when open, else the window height
//   kb.events.on('height', (h) => ...)  fires at open / close with the final height (also mirrored as gui.events 'keyboard' (h, kb))
//   kb.pressKey(key)                    what a tap does (tests, demos); kb.state = { layout, letters, shift, caps }
//
// DRAWING  all keys are painted into ONE canvas texture per page state (keyPainter.js) = one sprite, re-painted only on a page / shift change (a
//          small LRU of textures). A pressed key gets a translucent highlight panel (one per finger). Opening / closing slides the node (position
//          only). Nothing is rebuilt per frame; the gui update runs this widget only while it slides, repeats a key, or is blinking via TextLine.
// INPUT    a key fires on pointer DOWN (fast typing), with a small slop for the gaps; every finger is its own pointer, so two thumbs work. Holding
//          backspace repeats (editing.js repeatSchedule, driven by the gui update). A key with an `alt` (the Russian e -> yo, soft sign -> hard sign)
//          types its letter on release, or the alternate after REPEAT_DELAY_MS of holding. Presses in the preview row / padding are swallowed.
// FIELDS   the keyboard edits `field.editor` (editing.js) directly; Enter calls field.submit(), the close key field.blur().

import { Emitter } from '../../core/emitter.js';
import { Sprite } from '../../render/pixiDeps.js';
import { Widget } from '../core/widget.js';
import { safeRect } from '../core/layout.js';
import { ctx } from '../core/context.js';
import { palette } from '../core/theme.js';
import { Panel } from '../render/panel.js';
import { Rect } from '../render/rect.js';
import { createKeyboardState, nextLayout, getLayout, layoutRects, hitKey, keyOutput, DEFAULT_HIT_SLOP, isLetterLayout } from './layouts.js';
import { repeatSchedule, REPEAT_DELAY_MS } from './editing.js';
import { keyboardMetrics } from './keyboardMetrics.js';
import { paintKeys } from './keyPainter.js';
import { createCanvasPainter } from './canvasPainter.js';
import { TextLine } from './textLine.js';

export const SLIDE_MS = 150;
/** Field kinds whose letter page (EN / RU) is remembered between openings. */
const REMEMBER = new Set(['chat', 'search']);

const HIGHLIGHT = { fill: palette.goldHot, fillAlpha: 0.38, border: palette.goldHot, borderWidth: 1, radius: 5, shadow: null };
const HEADER = { fill: palette.inputBg, fillAlpha: 1, border: palette.gold, borderWidth: 1, radius: 3, shadow: null };

function tryCreatePainter() {
    if (typeof OffscreenCanvas === 'undefined' && typeof document === 'undefined') return null;
    return createCanvasPainter();
}

const scratchSafe = { x: 0, y: 0, w: 0, h: 0 };

export class OnScreenKeyboard extends Widget {
    /**
     * @param {object} [o]
     * @param {boolean} [o.animate=true]  slide in / out (false: instant, for tests)
     * @param {object|null} [o.painter]   texture provider (createCanvasPainter); null = draw nothing (node tests)
     */
    constructor(o = {}) {
        super({ name: 'OnScreenKeyboard', interactive: true, visible: false, ...o });
        this.events = new Emitter();
        this.field = null;
        this.state = createKeyboardState('en');
        this.animate = o.animate !== false;
        this.painter = o.painter === undefined ? tryCreatePainter() : o.painter;
        this.metrics = null;
        this._rects = null;
        this._rectsLayout = '';
        this._open = false;
        this._preview = true; // the echo row on top (off for a field that stays in view above the keyboard: field.keyboardPreview === false)
        this._slide = 0;
        this._dockY = 0;
        this._clock = 0;
        this._held = new Map(); // pointer id -> { rect, hl }
        this._rep = null; // backspace repeat { id, at, fired }
        this._hlFree = [];
        this._letters = null; // remembered letter page for free-text fields
        this._paintDirty = true;
        this._offs = [];
        if (!o.anchor) this.setAnchor({ h: 'center', v: 'bottom', to: 'safe' });

        this.bg = new Rect({ color: palette.panelWindow });
        this.edge = new Rect({ color: palette.border });
        this.header = new Panel({ style: HEADER });
        this.preview = new TextLine({});
        this.header.add(this.preview);
        this.add(this.bg, this.edge, this.header);
        this.keys = new Sprite();
        this.keys.roundPixels = false;
        this.node.addChild(this.keys);
        if (ctx.gui) this.relayout();
    }

    // ---- public state -----------------------------------------------------------------------------------------------------------------

    get isOpen() { return this._open; }

    /** UI px the keyboard covers above the bottom of the safe rect (0 when closed). */
    get height() { return this._open ? this.h : 0; }

    get coverTop() {
        const g = ctx.gui;
        if (!g) return 0;
        if (!this._open) return g.size.uiH;
        safeRect(g.size, scratchSafe);
        return scratchSafe.y + scratchSafe.h - this.h;
    }

    // ---- open / close -----------------------------------------------------------------------------------------------------------------

    open(field) {
        if (!field || !field.editor) return this;
        const hop = this.field !== field;
        this.field = field;
        this._preview = field.keyboardPreview !== false;
        this.header.visible = this._preview;
        this.preview.bind(field.editor);
        this.preview.setPlaceholder(field.placeholder || '');
        this.preview.setActive(true);
        if (hop || !this._open) this._resetState(field);
        const wasOpen = this._open;
        this._open = true;
        if (!this._visible) {
            this._slide = this.animate ? 0 : 1;
            this.visible = true;
        } else if (!this.animate) {
            this._slide = 1;
        }
        this.relayout();
        this._applySlide();
        this._ensurePainted();
        this.requestUpdate();
        if (!wasOpen || hop) this.events.emit('height', this.height);
        return this;
    }

    close({ blur = true } = {}) {
        if (!this._open) return this;
        const field = this.field;
        this._open = false;
        this.field = null;
        this._rep = null;
        this._releaseHeld();
        this.preview.setActive(false);
        this.preview.bind(null);
        if (ctx.gui && ctx.gui.pointers) ctx.gui.pointers.release(this);
        if (!this.animate) {
            this._slide = 0;
            this.visible = false;
        } else {
            this.requestUpdate();
        }
        this.events.emit('height', 0);
        if (blur && field && field.isFocused && field.blur) field.blur();
        return this;
    }

    /** The first page for a field: its kind's layout, or the letter page the user last chose for free-text kinds. */
    _resetState(field) {
        const d = field.defaults || {};
        let layout = d.layout || 'en';
        if (REMEMBER.has(field.kind) && this._letters && isLetterLayout(layout)) layout = this._letters;
        this.state = createKeyboardState(layout, layout);
        this._paintDirty = true;
    }

    // ---- layout -----------------------------------------------------------------------------------------------------------------------

    /** Recomputes the size from the safe rect and the gui scale (called on open and on gui resize). */
    relayout() {
        const g = ctx.gui;
        if (!g) return;
        safeRect(g.size, scratchSafe);
        const m = keyboardMetrics({ safeW: scratchSafe.w, safeH: scratchSafe.h, preview: this._preview });
        const changed = !this.metrics || m.width !== this.metrics.width || m.height !== this.metrics.height || m.gap !== this.metrics.gap || m.keysH !== this.metrics.keysH || m.headerH !== this.metrics.headerH;
        this.metrics = m;
        if (changed) {
            this._rects = null;
            this._paintDirty = true;
            this.setSize(m.width, m.height);
            this._layoutInner();
            this._ensurePainted();
        }
    }

    onResize() { this._layoutInner(); }

    _layoutInner() {
        const m = this.metrics;
        if (!m) return;
        this.bg.place(0, 0, this.w, this.h);
        this.edge.place(0, 0, this.w, 1);
        const boxH = m.headerH - m.padding;
        this.header.place(m.padding, m.padding, Math.max(0, this.w - 2 * m.padding), boxH);
        this.preview.place(8, 0, Math.max(0, this.header.w - 16), boxH);
        this.keys.position.set(0, m.headerH);
        this.keys.width = this.w;
        this.keys.height = m.keysH;
    }

    place(x, y, w, h) {
        this._dockY = y;
        super.place(x, y + this._offsetY(), w, h);
    }

    _offsetY() {
        if (this._slide >= 1) return 0;
        const e = 1 - (1 - this._slide) * (1 - this._slide);
        const inset = ctx.gui ? ctx.gui.size.safe.b : 0;
        return (1 - e) * (this.h + inset);
    }

    _applySlide() {
        const y = this._dockY + this._offsetY();
        if (y !== this.y) {
            this.y = y;
            this.node.position.set(this.x, y);
            this._markDirty();
        }
    }

    onRescale() {
        if (this.painter) this.painter.clear();
        this._paintDirty = true;
        this.metrics = null; // sizes follow the new scale: relayout() runs on the gui 'resize' that follows
    }

    // ---- drawing ----------------------------------------------------------------------------------------------------------------------

    _keyRects() {
        if (!this._rects || this._rectsLayout !== this.state.layout) {
            const m = this.metrics;
            this._rects = layoutRects(getLayout(this.state.layout), { width: this.w, height: m.keysH, gap: m.gap, padding: m.padding });
            this._rectsLayout = this.state.layout;
        }
        return this._rects;
    }

    _ensurePainted() {
        if (!this._paintDirty || !this.painter || !this.metrics || !this._visible || this.w <= 0) return;
        this._paintDirty = false;
        const st = this.state;
        const m = this.metrics;
        const res = (ctx.resolution || 1) * (ctx.uiScale || 1);
        const rects = this._keyRects();
        const key = `${st.layout}|${st.shift ? 1 : 0}${st.caps ? 1 : 0}|${this.w}x${m.keysH}|${m.gap}|${res}`;
        this.keys.texture = this.painter.get(key, this.w, m.keysH, res, (g) => paintKeys(g, rects, st, { width: this.w, height: m.keysH, scale: res }));
        this.keys.width = this.w;
        this.keys.height = m.keysH;
        this._markDirty();
    }

    _setState(next) {
        if (next === this.state) return;
        const layoutChanged = next.layout !== this.state.layout;
        this.state = next;
        if (layoutChanged) this._rects = null;
        if (this.field && REMEMBER.has(this.field.kind) && isLetterLayout(next.layout)) this._letters = next.layout;
        this._paintDirty = true;
        this._ensurePainted();
    }

    // ---- keys -------------------------------------------------------------------------------------------------------------------------

    /** What pressing `key` does in the current state (a layout key from layouts.js). */
    pressKey(key) {
        const f = this.field;
        const ed = f ? f.editor : null;
        switch (key.type) {
            case 'char':
            case 'space':
                if (ed) ed.insert(keyOutput(key, this.state), ctx.now());
                this._setState(nextLayout(this.state, key.type));
                break;
            case 'backspace':
                if (ed) ed.backspace();
                break;
            case 'enter':
                if (f && f.submit) f.submit();
                break;
            case 'close':
                this.close();
                break;
            default:
                this._setState(nextLayout(this.state, key.type));
        }
    }

    _hitSlop() {
        return Math.max(DEFAULT_HIT_SLOP, (this.metrics ? this.metrics.gap : 4) * 1.5);
    }

    // ---- pointer ----------------------------------------------------------------------------------------------------------------------

    onPointerDown(e) {
        if (!this._open) return false;
        if (e.type === 'mouse' && e.button !== 0) return true;
        const m = this.metrics;
        const rect = m ? hitKey(this._keyRects(), e.lx, e.ly - m.headerH, this._hitSlop()) : null;
        if (!rect) return true; // padding / preview row: swallowed
        const held = { rect, hl: this._showHighlight(rect), at: this._clock, fired: false };
        this._held.set(e.id, held);
        if (rect.key.alt) {
            // A key with a long-press alternate (e -> yo): typed on release, or the alternate once the finger has stayed.
            this.requestUpdate();
            return true;
        }
        this.pressKey(rect.key);
        if (rect.key.type === 'backspace' && this._open) {
            this._rep = { id: e.id, at: this._clock, fired: 0 };
            this.requestUpdate();
        }
        return true;
    }

    onPointerUp(e) { this._lift(e.id, true); }
    onPointerCancel(e) { this._lift(e.id, false); }

    _lift(id, released = false) {
        const h = this._held.get(id);
        if (h) {
            this._hideHighlight(h.hl);
            this._held.delete(id);
            if (released && h.rect.key.alt && !h.fired && this._open) this.pressKey(h.rect.key);
        }
        if (this._rep && this._rep.id === id) this._rep = null;
    }

    _releaseHeld() {
        for (const h of this._held.values()) this._hideHighlight(h.hl);
        this._held.clear();
    }

    _showHighlight(rect) {
        let hl = this._hlFree.pop();
        if (!hl) {
            hl = new Panel({ style: HIGHLIGHT });
            this.add(hl);
        }
        hl.place(rect.x, rect.y + this.metrics.headerH, rect.w, rect.h);
        hl.node.visible = true; // node only: a widget visibility flip would ask for a layout pass per key press
        this._markDirty();
        return hl;
    }

    _hideHighlight(hl) {
        hl.node.visible = false;
        this._hlFree.push(hl);
        this._markDirty();
    }

    // ---- per frame --------------------------------------------------------------------------------------------------------------------

    onUpdate(dtMs) {
        this._clock += dtMs;
        let busy = false;
        const target = this._open ? 1 : 0;
        if (this._slide !== target) {
            const step = dtMs / SLIDE_MS;
            this._slide = target > this._slide ? Math.min(1, this._slide + step) : Math.max(0, this._slide - step);
            this._applySlide();
            if (this._slide === 0 && !this._open) this.visible = false;
            busy = this._slide !== target;
        }
        for (const h of this._held.values()) {
            if (!h.rect.key.alt || h.fired) continue;
            if (this._clock - h.at >= REPEAT_DELAY_MS) {
                h.fired = true;
                this.pressKey(h.rect.key.alt);
            } else {
                busy = true;
            }
        }
        const rep = this._rep;
        if (rep) {
            const r = repeatSchedule(rep.at, this._clock, rep.fired);
            if (r.fire && this.field) {
                const ed = this.field.editor;
                for (let i = 0; i < Math.min(r.count, 30); i++) if (!ed.backspace()) break;
                rep.fired = r.total;
            }
            busy = true;
        }
        return busy;
    }

    onDestroy() {
        for (const off of this._offs) off();
        this._offs.length = 0;
        if (this.painter) this.painter.clear();
        const g = ctx.gui;
        if (g && g.keyboard === this) g.keyboard = null;
    }
}

/**
 * Creates the gui's keyboard (once): mounts it in the overlay layer under the toasts / tooltips, opens it when a TextField with `wantsOsk` takes
 * the focus and closes it when the focus goes elsewhere, re-sizes it with the gui and mirrors its 'height' event as gui.events 'keyboard' (h, kb).
 */
export function createKeyboard(gui, opts = {}) {
    if (gui.keyboard) return gui.keyboard;
    const kb = new OnScreenKeyboard(opts);
    gui.keyboard = kb;
    gui.layers.overlay.addAt(kb, 0);
    kb._offs.push(
        gui.focus.on('change', (cur) => {
            if (cur && cur.wantsOsk && cur.editor) kb.open(cur);
            else if (kb.isOpen) kb.close({ blur: false });
        }),
        gui.events.on('resize', () => kb.relayout()),
        kb.events.on('height', (h) => gui.events.emit('keyboard', h, kb)),
    );
    kb.relayout();
    return kb;
}

/** gui.keyboard, created on first use. */
export function ensureKeyboard(gui) {
    return gui.keyboard || createKeyboard(gui);
}
