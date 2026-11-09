// Panel: a rectangle with fill, border, rounded corners and an optional drop shadow, as ONE 9-slice sprite whose texture is drawn procedurally per
// style (render/panelTextures.js). Children of the panel are ordinary widgets placed in the panel's own coordinates.
//
//   new Panel({ style: 'window'|'hud'|'hudDim'|'log'|'tooltip'|'toast'|'slot'|'cell'|... (theme.js panelStyles) or a style object,
//               w, h, blocks })
//   panel.setStyle(nameOrObject)     swaps the look (a texture swap, no allocation)
//   blocks: true makes the panel swallow pointers inside it (interactive with no handler): a window must not let taps reach the world.
// The shadow is drawn OUTSIDE the panel's rect (in the texture's margin); the widget's w / h are the box itself.

import { NineSliceSprite } from '../../render/pixiDeps.js';
import { Widget } from '../core/widget.js';
import { ctx } from '../core/context.js';
import { panelStyles } from '../core/theme.js';

export function resolvePanelStyle(s) {
    const st = typeof s === 'string' ? panelStyles[s] : s;
    if (!st) throw new Error(`unknown panel style '${String(s)}'`);
    return st;
}

export class Panel extends Widget {
    constructor(o = {}) {
        super({ ...o, interactive: o.interactive ?? Boolean(o.blocks) });
        this._style = resolvePanelStyle(o.style || 'window');
        this.slice = null;
        this._rec = null;
        this._bind();
    }

    get style() { return this._style; }

    setStyle(s) {
        const st = resolvePanelStyle(s);
        if (st === this._style) return this;
        this._style = st;
        this._bind();
        return this;
    }

    _bind() {
        const panels = ctx.panels;
        if (!panels) return;
        const rec = panels.get(this._style);
        if (rec === this._rec) return;
        this._rec = rec;
        if (!this.slice) {
            this.slice = new NineSliceSprite({ texture: rec.texture, leftWidth: rec.cap, rightWidth: rec.cap, topHeight: rec.cap, bottomHeight: rec.cap, width: 1, height: 1, roundPixels: true });
            this.node.addChildAt(this.slice, 0);
        } else {
            const s = this.slice;
            s.texture = rec.texture;
            s.leftWidth = rec.cap;
            s.rightWidth = rec.cap;
            s.topHeight = rec.cap;
            s.bottomHeight = rec.cap;
        }
        this.slice.position.set(-rec.pad, -rec.pad);
        this._fit();
        this._markDirty();
    }

    _fit() {
        if (!this.slice || !this._rec) return;
        const pad2 = this._rec.pad * 2;
        this.slice.width = this.w + pad2;
        this.slice.height = this.h + pad2;
    }

    onResize() { this._fit(); }
    onRescale() { this._rec = null; this._bind(); }
    onDestroy() { if (this.slice) this.slice.destroy(); this.slice = null; }
}
