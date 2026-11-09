// Tooltip: the floating info box (skills, buffs, items) and the manager that decides when to show it.
//
//   Content: { name, meta, lines: [ 'plain text' | { depth, text } ] }  (the same shape as ui/components/tooltipBox.js; depth > 0 gets a bullet and
//   an indent). Any widget can carry one: `widget.tooltip = () => content | null` - the getter runs when the tooltip is shown (live data).
//   Mouse: hovering such a widget shows it next to the cursor and it follows; leaving hides it. Touch: tapping the widget toggles it and it hides
//   itself after TOUCH_HIDE_MS. Placement uses logic/tooltipPosition.js (flip to the side that fits, clamp) inside the SAFE rect.
//
//   const tips = gui.tooltips;           tips.show(content, x, y)  tips.hide()   tips.isShown
// Pooled: a fixed set of labels reused for every content (a long tooltip grows the pool once); showing the same text again costs no raster.

import { Widget } from '../core/widget.js';
import { Panel } from './panel.js';
import { Label } from './label.js';
import { safeRect } from '../core/layout.js';
import { ctx } from '../core/context.js';
import { palette, textStyle, metrics } from '../core/theme.js';
import { computeTooltipPosition } from '../../logic/tooltipPosition.js';

export const TOUCH_HIDE_MS = 3500;
export const MAX_WIDTH = 280;
const PAD_X = 9;
const PAD_Y = 6;
const INDENT = 12;
const BULLETS = ['•', '◦', '▸'];
const NAME_STYLE = textStyle({ size: metrics.fs, color: palette.gold, bold: true });
const META_STYLE = textStyle({ size: metrics.fsSm, color: palette.tipMeta });
const LINE_STYLE = textStyle({ size: metrics.fs, color: palette.tipLine });

const bounds = { x: 0, y: 0, w: 0, h: 0 };

export class Tooltip extends Widget {
    constructor() {
        super({ visible: false, name: 'Tooltip' });
        this.panel = new Panel({ style: 'tooltip' });
        this.nameLabel = new Label({ text: '', style: NAME_STYLE, maxW: MAX_WIDTH - PAD_X * 2 });
        this.metaLabel = new Label({ text: '', style: META_STYLE, maxW: MAX_WIDTH - PAD_X * 2 });
        this.add(this.panel, this.nameLabel, this.metaLabel);
        this.lines = [];
        this._hideIn = 0;
    }

    /** Fills the box from `content` and sizes it; the position is set by placeAt. */
    setContent(content) {
        const inner = MAX_WIDTH - PAD_X * 2;
        let y = PAD_Y;
        let right = 0;
        const put = (label, text, indent, gap) => {
            label.setText(text);
            label.visible = text !== '';
            if (text === '') return;
            label.setMaxWidth(inner - indent, 0);
            label.place(PAD_X + indent, y + gap, label.w, label.h);
            y += gap + label.h;
            right = Math.max(right, PAD_X + indent + label.w);
        };
        put(this.nameLabel, content.name ? String(content.name) : '', 0, 0);
        put(this.metaLabel, content.meta ? String(content.meta) : '', 0, 1);
        const src = Array.isArray(content.lines) ? content.lines : [];
        let n = 0;
        for (const raw of src) {
            const line = typeof raw === 'string' ? { depth: 0, text: raw } : raw;
            if (!line || line.text === undefined) continue;
            const depth = Math.max(0, Number(line.depth) || 0);
            let label = this.lines[n];
            if (!label) {
                label = new Label({ text: '', style: LINE_STYLE });
                this.lines.push(label);
                this.add(label);
            }
            n++;
            put(label, depth > 0 ? `${BULLETS[(depth - 1) % BULLETS.length]} ${line.text}` : String(line.text), depth > 0 ? depth * INDENT : 0, 2);
        }
        for (let i = n; i < this.lines.length; i++) this.lines[i].visible = false;
        const w = Math.min(MAX_WIDTH, right + PAD_X);
        const h = y + PAD_Y;
        this.panel.place(0, 0, w, h);
        this.place(this.x, this.y, w, h);
    }

    /** Puts the box near the point (x, y) in UI px, flipped / clamped inside the safe rect. */
    placeAt(x, y) {
        const g = ctx.gui;
        if (g) safeRect(g.size, bounds); else { bounds.x = 0; bounds.y = 0; bounds.w = 1e6; bounds.h = 1e6; }
        const p = computeTooltipPosition(x - bounds.x, y - bounds.y, this.w, this.h, bounds.w, bounds.h);
        this.place(Math.round(bounds.x + p.x), Math.round(bounds.y + p.y), this.w, this.h);
        this._markDirty();
    }

    onUpdate(dtMs) {
        if (this._hideIn <= 0) return false;
        this._hideIn -= dtMs;
        if (this._hideIn <= 0) { this.visible = false; return false; }
        return true;
    }
}

/** Decides when the shared Tooltip shows: hover for the mouse, tap for touch. Created by the Gui (`gui.tooltips`). */
export class TooltipManager {
    constructor(layer) {
        this.box = new Tooltip();
        layer.add(this.box);
        this.owner = null;
    }

    get isShown() { return this.box.visible; }

    show(content, x, y, owner = null, autoHideMs = 0) {
        if (!content) { this.hide(); return; }
        this.owner = owner;
        this.box.setContent(content);
        this.box.placeAt(x, y);
        this.box.visible = true;
        this.box._hideIn = autoHideMs;
        if (autoHideMs > 0) this.box.requestUpdate();
    }

    hide() {
        this.owner = null;
        this.box._hideIn = 0;
        if (this.box.visible) this.box.visible = false;
    }

    static find(w) {
        while (w && !w.tooltip) w = w.parent;
        return w;
    }

    /** Pointers' onHover: `target` is the widget under the mouse (or null). */
    hover(target, ev) {
        if (ev.type !== 'mouse') return;
        const w = TooltipManager.find(target);
        if (!w) { if (this.box.visible && this.owner !== null) this.hide(); return; }
        if (w !== this.owner) {
            const c = w.tooltip();
            if (!c) { this.hide(); return; }
            this.show(c, ev.x, ev.y, w);
        } else {
            this.box.placeAt(ev.x, ev.y);
        }
    }

    /** Pointers' onTap: a tap on a widget with a tooltip toggles it (touch only; the mouse uses hover). */
    tapped(widget, ev) {
        if (ev.type === 'mouse') return;
        const w = TooltipManager.find(widget);
        if (!w) { this.hide(); return; }
        if (this.owner === w && this.box.visible) { this.hide(); return; }
        const c = w.tooltip();
        if (!c) { this.hide(); return; }
        this.show(c, ev.x, ev.y, w, TOUCH_HIDE_MS);
    }
}
