// Label: text drawn from a cached texture (render/textures.js acquireText: Canvas2D rasterised at size x uiScale x resolution, shared LRU cache, emoji
// work). setText() re-rasterises ONLY when the string (or style) differs from the current one; a string seen before comes straight from the cache.
//
//   new Label({ text, size, color, bold, stroke, align, lineHeight,    style fields (theme.js textStyle) - or pass `style` (an interned style)
//               maxW, maxLines,     wrap at spaces to maxW UI px, cap the lines (ellipsis); maxLines defaults to 1 when w is given
//               fitMin,             (with maxW) the label must fit its box with whole words: the font shrinks from the style's size down to fitMin UI px,
//                                   and only then is an over-wide word cut with an ellipsis (a word is never broken in the middle); label.fontSize = the size used
//               w, h, valign,       a fixed box: text is aligned inside it (align left / center / right, valign top / middle / bottom), long
//                                   single-line text is cut with an ellipsis at w
//               x, y, anchor, ... })  Widget options
//   label.setText(str)  label.setColor(rgb)  label.setStyle({size, bold, ...})  label.setMaxWidth(maxW, maxLines)  label.setFit(fitMin)  label.text
// Size: without a fixed w / h the label is as big as its text (UI px). After a change that alters the size
// the label calls invalidate(). The label holds a PINNED cache entry: destroy() labels you throw away.

import { Sprite } from '../../render/pixiDeps.js';
import { Widget } from '../core/widget.js';
import { ctx } from '../core/context.js';
import { textStyle, texts } from '../core/theme.js';

export class Label extends Widget {
    constructor(o = {}) {
        super(o);
        this._fixedW = o.w > 0;
        this._fixedH = o.h > 0;
        this._text = o.text === undefined || o.text === null ? '' : String(o.text);
        this._style = o.style || textStyle({ size: o.size, color: o.color, bold: o.bold, stroke: o.stroke, align: o.align, lineHeight: o.lineHeight, font: o.font });
        this.maxW = o.maxW || (this._fixedW ? o.w : 0);
        this.maxLines = o.maxLines === undefined ? (this._fixedW && !(o.maxW > 0) ? 1 : 0) : o.maxLines;
        this.fitMin = o.fitMin || 0;
        this.valign = o.valign || 'top';
        this._rec = null;
        this.sprite = new Sprite();
        this.sprite.roundPixels = true;
        this.sprite.visible = false;
        this.node.addChild(this.sprite);
        this._apply();
    }

    get text() { return this._text; }
    get style() { return this._style; }

    /** The font size (UI px) the text is drawn at: the style's, or the smaller one a `fitMin` label shrank to. */
    get fontSize() { return this._rec && this._rec.size ? this._rec.size : this._style.size; }

    setText(t) {
        const s = t === undefined || t === null ? '' : String(t);
        if (s === this._text) return this;
        this._text = s;
        this._apply();
        return this;
    }

    setColor(rgb) {
        return this.setStyle({ color: rgb });
    }

    /** Merges style fields (size, color, bold, stroke, align, lineHeight) into the current style. */
    setStyle(patch) {
        const c = this._style;
        const next = textStyle({
            size: patch.size ?? c.size, color: patch.color ?? c.color, bold: patch.bold ?? c.bold, stroke: 'stroke' in patch ? patch.stroke : c.stroke,
            align: patch.align ?? c.align, lineHeight: patch.lineHeight ?? c.lineHeight, font: patch.font ?? c.font,
        });
        if (next === c) return this;
        this._style = next;
        this._apply();
        return this;
    }

    setMaxWidth(maxW, maxLines = this.maxLines) {
        if (maxW === this.maxW && maxLines === this.maxLines) return this;
        this.maxW = maxW;
        this.maxLines = maxLines;
        this._apply();
        return this;
    }

    /** Turns the shrink-to-fit on (fitMin UI px, the smallest size) or off (0). */
    setFit(fitMin) {
        fitMin = fitMin || 0;
        if (fitMin === this.fitMin) return this;
        this.fitMin = fitMin;
        this._apply();
        return this;
    }

    _apply() {
        const reg = ctx.registry;
        const old = this._rec;
        if (!reg || this._text === '') {
            this._rec = null;
            this.sprite.visible = false;
            if (old && reg) reg.releaseText(old);
            this._fit(0, 0);
            return;
        }
        const rec = reg.acquireText(this._text, this._style, ctx.uiScale, ctx.resolution, this.maxW, this.maxLines, this.fitMin);
        if (old && reg) reg.releaseText(old);
        this._rec = rec;
        this.sprite.texture = rec.texture;
        this.sprite.visible = true;
        this._fit(rec.tw, rec.th);
        // Align the text box inside a fixed box.
        const al = this._style.align;
        const ox = this._fixedW ? (al === 'center' ? (this.w - rec.tw) / 2 : al === 'right' ? this.w - rec.tw : 0) : 0;
        const oy = this._fixedH ? (this.valign === 'middle' ? (this.h - rec.th) / 2 : this.valign === 'bottom' ? this.h - rec.th : 0) : 0;
        this.sprite.position.set(ox - rec.padX, oy - rec.padY);
        this._markDirty();
    }

    /** Takes the text box size as the widget size unless that dimension is fixed. */
    _fit(tw, th) {
        const w = this._fixedW ? this.w : tw;
        const h = this._fixedH ? this.h : th;
        if (w !== this.w || h !== this.h) this.setSize(w, h);
    }

    onResize() {
        // A fixed box that changed: re-align. (Called from setSize / place.)
        if (this._rec && (this._fixedW || this._fixedH)) {
            const rec = this._rec;
            const al = this._style.align;
            const ox = this._fixedW ? (al === 'center' ? (this.w - rec.tw) / 2 : al === 'right' ? this.w - rec.tw : 0) : 0;
            const oy = this._fixedH ? (this.valign === 'middle' ? (this.h - rec.th) / 2 : this.valign === 'bottom' ? this.h - rec.th : 0) : 0;
            this.sprite.position.set(ox - rec.padX, oy - rec.padY);
        }
    }

    /** uiScale / resolution changed or the text cache was cleared: rasterise again. */
    onRescale() {
        this._apply(); // acquires the record for the new scale, then releases the old one (releasing a dead record is harmless)
    }

    onDestroy() {
        if (this._rec && ctx.registry) ctx.registry.releaseText(this._rec);
        this._rec = null;
        this.sprite.destroy({ texture: false });
    }
}

export { texts };
