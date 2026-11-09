// FramePanel: a translucent HUD panel that holds a vertical column of rows (the DOM `.panel.translucent` with padding and a flex column).
// The panel's HEIGHT follows its content; the width is fixed. Rows are added to `panel.col` (a Flow column with align 'stretch': Bars and
// other rows take the inner width).
//
//   const p = new FramePanel({ style: 'hud', w: 170, padding: { l: 7, t: 5, r: 7, b: 6 }, gap: 3 });
//   p.col.add(row1, row2);     p.setWidth(180)
// HeadRow: a left label that is cut with an ellipsis (or wraps, `lines`), with fixed-size widgets on its right (level, info icon, buttons).

import { Widget, Flow } from '../core/widget.js';
import { Panel } from '../render/panel.js';
import { normPadding } from '../core/layout.js';
import { tapSize } from '../core/theme.js';
import { ctx } from '../core/context.js';

export class FramePanel extends Panel {
    /** `blocks` (default true): the panel swallows pointers like the DOM `.panel` (a tap on the HUD must not walk the character). */
    constructor(o = {}) {
        super({ style: o.style || 'hud', w: o.w || 0, h: 0, name: o.name, blocks: o.blocks !== false });
        this.pad = normPadding(o.padding === undefined ? { l: 7, t: 5, r: 7, b: 6 } : o.padding);
        this.col = new Flow({ dir: 'column', gap: o.gap ?? 3, w: Math.max(0, this.w - this.pad.l - this.pad.r), align: 'stretch', x: this.pad.l, y: this.pad.t });
        this.add(this.col);
    }

    setWidth(w) {
        if (w === this.w) return this;
        this.w = w;
        this.col.setSize(Math.max(0, w - this.pad.l - this.pad.r), this.col.h);
        this.onResize();
        this.invalidate();
        return this;
    }

    /** Layout, bottom-up: the height is the content's plus the padding. */
    onMeasure() {
        const h = this.pad.t + this.col.h + this.pad.b;
        if (h !== this.h) {
            this.h = h;
            this.onResize();
        }
    }
}

/**
 * A row with a flexible left label and fixed `right` widgets (placed from the right edge, in order, `gap` apart). The label takes ONE line (an
 * ellipsis cuts it) unless `lines` allows more: it then wraps to the room left of the right widgets, and the row is as tall as the wrapped text.
 */
export class HeadRow extends Widget {
    constructor({ left, right = [], gap = 6, lines = 1, name } = {}) {
        super({ name });
        this.leftLabel = left;
        this.rightItems = right;
        this.gap = gap;
        this.lines = lines;
        this.add(left, ...right);
    }

    onMeasure() {
        let h = this.leftLabel.h;
        for (const r of this.rightItems) if (r.visible && r.h > h) h = r.h;
        if (h !== this.h) {
            this.h = h;
            this.onResize();
        }
    }

    onArrange() {
        let x = this.w;
        for (let i = this.rightItems.length - 1; i >= 0; i--) {
            const r = this.rightItems[i];
            if (!r.visible) continue;
            x -= r.w;
            r.place(x, Math.round((this.h - r.h) / 2), r.w, r.h);
            x -= this.gap;
        }
        // x is now the left edge of the leftmost right widget minus the gap (or the full width when none shows): the label's room.
        this.leftLabel.setMaxWidth(Math.max(8, x), this.lines);
        this.leftLabel.place(0, Math.round((this.h - this.leftLabel.h) / 2), this.leftLabel.w, this.leftLabel.h);
    }
}

/**
 * A panel around ONE label, sized to it (padX / padY) and centred: the gold counter, the autopilot badge, the fps strip.
 * `tapMin: true` keeps the height at the 40 CSS px touch target (it follows the scale on every layout).
 */
export class LabelPanel extends Panel {
    constructor({ style = 'hud', label, padX = 8, padY = 4, tapMin = false, minW = 0, blocks = false, name } = {}) {
        super({ style, name, blocks });
        this.label = label;
        this.padX = padX;
        this.padY = padY;
        this.tapMin = tapMin;
        this.minW = minW;
        this.add(label);
        this.onMeasure();
    }

    onMeasure() {
        const w = Math.max(this.minW, this.label.w + this.padX * 2);
        const h = Math.max(this.tapMin ? tapSize() : 0, this.label.h + this.padY * 2);
        if (w !== this.w || h !== this.h) {
            this.w = w;
            this.h = h;
            this.onResize();
        }
    }

    onArrange() {
        this.label.place(Math.round((this.w - this.label.w) / 2), Math.round((this.h - this.label.h) / 2), this.label.w, this.label.h);
        this.arrangeAnchored();
    }
}
