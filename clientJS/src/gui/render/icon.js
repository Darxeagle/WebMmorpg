// Icon: an emoji (item icons are emoji) or a registered texture frame, centred in a square of `size` UI px.
//   new Icon({ emoji: '⚔️', size: 26 })        rasterised through the same text cache as Label (colour emoji font fallback)
//   new Icon({ frame: 'itemSword', size: 32, tint })       a frame registered with renderer.registerTexture (scaled to fit, aspect kept)
//   icon.setEmoji(str)  icon.setFrame(id)  icon.setTint(rgb)
// An emoji is NOT tinted (it would multiply the colour glyph); tint only applies to frames.

import { Sprite } from '../../render/pixiDeps.js';
import { Widget } from '../core/widget.js';
import { ctx } from '../core/context.js';
import { Label } from './label.js';
import { textStyle } from '../core/theme.js';

export class Icon extends Widget {
    constructor(o = {}) {
        super({ ...o, w: o.size || o.w || 24, h: o.size || o.h || 24 });
        this.size = o.size || o.w || 24;
        this._frame = o.frame || null;
        this._tint = o.tint ?? 0xffffff;
        this.sprite = new Sprite();
        this.sprite.roundPixels = true;
        this.sprite.visible = false;
        this.node.addChild(this.sprite);
        this.label = new Label({ text: o.emoji || '', style: textStyle({ size: this.size * 0.85, color: 0xffffff }), visible: Boolean(o.emoji) });
        this.add(this.label);
        this._fitEmoji();
        this._applyFrame();
    }

    get emoji() { return this.label.text; }

    setEmoji(e) {
        this._frame = null;
        this.label.visible = Boolean(e);
        this.label.setText(e || '');
        this._applyFrame();
        this._fitEmoji();
        return this;
    }

    setFrame(id) {
        this._frame = id || null;
        this.label.setText('');
        this.label.visible = false;
        this._applyFrame();
        return this;
    }

    setTint(rgb) {
        this._tint = rgb;
        this.sprite.tint = rgb;
        this._markDirty();
        return this;
    }

    _fitEmoji() {
        // Centre the glyph box in the icon square (the label is auto-sized to its text).
        this.label.setPos(Math.round((this.size - this.label.w) / 2), Math.round((this.size - this.label.h) / 2));
    }

    _applyFrame() {
        const rec = this._frame && ctx.registry && ctx.registry.frame ? ctx.registry.frame(this._frame) : null;
        if (!rec) { this.sprite.visible = false; return; }
        const k = Math.min(this.size / rec.w, this.size / rec.h);
        this.sprite.texture = rec.texture;
        this.sprite.scale.set(k, k);
        this.sprite.position.set((this.size - rec.w * k) / 2, (this.size - rec.h * k) / 2);
        this.sprite.tint = this._tint;
        this.sprite.visible = true;
        this._markDirty();
    }

    onRescale() {
        this._applyFrame();
        this._fitEmoji();
    }

    onDestroy() { this.sprite.destroy({ texture: false }); }
}
