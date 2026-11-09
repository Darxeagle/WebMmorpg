// Procedural 9-slice textures for Panel / Button / Slot / Tooltip / Toast: fill, border, corner radius and drop shadow drawn once per style with
// Canvas2D, cached per (style, quantised uiScale, resolution). A texture is tiny (about 70 x 70 UI px: corners + a 2 px stretchable centre), so
// a panel of any size is ONE NineSliceSprite (one quad grid, one texture). The shadow lives in the texture's margin (`pad` UI px around the box).
//
//   const tex = panels.get(panelStyles.window)  ->  { texture, cap, pad }
//     cap   UI px of the texture that are corners (the NineSliceSprite's leftWidth / topHeight / ...)
//     pad   UI px of shadow margin: the sprite is drawn at (-pad, -pad) and is (w + 2 pad) x (h + 2 pad)
// The textures are NOT in the shared atlas: a style is used by many panels, so there are only a handful of them, and the atlas never reclaims
// space when the scale changes (a re-drawn style would leak a slot each time).

import { Texture, CanvasSource } from '../../render/pixiDeps.js';
import { makeCanvas } from '../../core/canvas.js';
import { rgbToCss } from '../../core/color.js';

const CENTER_UI = 2;

function rgba(rgb, a) {
    const r = (rgb >> 16) & 255;
    const g = (rgb >> 8) & 255;
    const b = rgb & 255;
    return `rgba(${r},${g},${b},${a})`;
}

function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.arcTo(x + w, y, x + w, y + rr, rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
    ctx.lineTo(x + rr, y + h);
    ctx.arcTo(x, y + h, x, y + h - rr, rr);
    ctx.lineTo(x, y + rr);
    ctx.arcTo(x, y, x + rr, y, rr);
    ctx.closePath();
}

/** The geometry of a style's texture in UI px: { pad, cap, size }. Pure. */
export function panelGeometry(style) {
    const sh = style.shadow;
    const pad = sh ? Math.ceil(sh.blur + Math.abs(sh.dy || 0)) : 0;
    const cap = pad + Math.ceil(style.radius) + Math.ceil(style.borderWidth || 0) + 1;
    return { pad, cap, size: cap * 2 + CENTER_UI };
}

export class PanelTextures {
    /** @param {{makeCanvas?: Function, makeTexture?: Function}} [o] injectable for tests */
    constructor(o = {}) {
        this._makeCanvas = o.makeCanvas || makeCanvas;
        this._makeTexture = o.makeTexture || ((canvas, resolution) => new Texture({ source: new CanvasSource({ resource: canvas, resolution, autoGarbageCollect: false }) }));
        this.q = 1;
        this.res = 1;
        /** @type {Map<object, {texture: any, cap: number, pad: number}>} */
        this._cache = new Map();
        this.stats = { built: 0 };
    }

    /** Sets the scale the textures are drawn at; a change drops every texture (panels re-fetch in onRescale). Returns true when it changed. */
    setScale(uiScale, resolution) {
        const q = Math.max(0.05, Math.round(uiScale * 20) / 20);
        if (q === this.q && resolution === this.res) return false;
        this.q = q;
        this.res = resolution;
        this.clear();
        return true;
    }

    get(style) {
        let rec = this._cache.get(style);
        if (!rec) {
            rec = this._build(style);
            this._cache.set(style, rec);
        }
        return rec;
    }

    _build(style) {
        const { pad, cap, size } = panelGeometry(style);
        const r = this.res * this.q;
        const px = Math.max(1, Math.round(size * r));
        const canvas = this._makeCanvas(px, px);
        // Texture first, drawing second: see TextureRegistry._rasterise (a fractional resolution makes Pixi re-assign canvas.width, which clears it).
        const texture = this._makeTexture(canvas, r);
        const ctx = canvas.getContext('2d');
        ctx.scale(canvas.width / size, canvas.height / size);
        const box = size - pad * 2;
        const rad = style.radius;
        const bw = style.borderWidth || 0;
        const sh = style.shadow;
        if (sh) {
            // The shadow of the box only: draw the box with a shadow, then erase the box itself so a translucent fill does not show it through.
            ctx.save();
            ctx.shadowColor = rgba(sh.color ?? 0, sh.alpha);
            ctx.shadowBlur = sh.blur * (px / size);
            ctx.shadowOffsetY = (sh.dy || 0) * (px / size);
            ctx.shadowOffsetX = 0;
            ctx.fillStyle = '#000';
            roundRectPath(ctx, pad, pad, box, box, rad);
            ctx.fill();
            ctx.restore();
            ctx.save();
            ctx.globalCompositeOperation = 'destination-out';
            ctx.fillStyle = '#000';
            roundRectPath(ctx, pad, pad, box, box, rad);
            ctx.fill();
            ctx.restore();
        }
        ctx.fillStyle = rgba(style.fill, style.fillAlpha);
        roundRectPath(ctx, pad, pad, box, box, rad);
        ctx.fill();
        if (bw > 0) {
            ctx.strokeStyle = rgbToCss(style.border);
            ctx.lineWidth = bw;
            roundRectPath(ctx, pad + bw / 2, pad + bw / 2, box - bw, box - bw, Math.max(0, rad - bw / 2));
            ctx.stroke();
        }
        this.stats.built++;
        return { texture, cap, pad };
    }

    clear() {
        for (const rec of this._cache.values()) if (rec.texture && rec.texture.destroy) rec.texture.destroy(true);
        this._cache.clear();
    }

    destroy() {
        this.clear();
    }
}
