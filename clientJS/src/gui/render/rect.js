// Rect: a solid coloured rectangle (one stretched sprite of the shared white texture). Dividers, scrims, bar fills, cooldown shades.
//   new Rect({ w, h, color: 0xRRGGBB, alpha })      setColor(rgb[, alpha])
// Drawn with roundPixels so edges stay crisp when the gui scale is fractional.

import { Sprite } from '../../render/pixiDeps.js';
import { Widget } from '../core/widget.js';
import { ctx } from '../core/context.js';

export class Rect extends Widget {
    constructor(o = {}) {
        super(o);
        this.color = o.color ?? 0xffffff;
        this.sprite = new Sprite();
        this.sprite.roundPixels = true;
        this.node.addChild(this.sprite);
        this._bound = false;
        this._bind();
        this._paint();
    }

    /** The white texture comes from the registry; without one (tests) the sprite stays empty. */
    _bind() {
        if (this._bound) return;
        const f = ctx.registry && ctx.registry.frame ? ctx.registry.frame('$white') : null;
        if (f) {
            this.sprite.texture = f.texture;
            this._bound = true;
        }
    }

    _paint() {
        this.sprite.tint = this.color;
        this.sprite.scale.set(this.w / 4, this.h / 4);
    }

    setColor(rgb, alpha) {
        if (rgb !== this.color) {
            this.color = rgb;
            this.sprite.tint = rgb;
            this._markDirty();
        }
        if (alpha !== undefined) this.alpha = alpha;
        return this;
    }

    onResize() { this._paint(); }
    onRescale() { this._bind(); }
}
