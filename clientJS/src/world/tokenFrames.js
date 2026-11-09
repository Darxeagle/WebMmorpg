// Procedural token frames registered with the renderer on demand: the fallback disc (art missing or still downloading), the depleted node's
// stump, shot discs and the token of loot (the item's icon picture, or a letter tile while it is missing). Each is built once per key and cached by id (a frame id string is what a BodyItem carries).
// Ports of billboard_body.gd show_disc, proc_textures.gd (stump) and shot_view.gd's disc.
import { rgbToCss } from '../core/color.js';
import { makeCanvas } from '../core/canvas.js';
import { CATEGORY_COLOR, PLACEHOLDER_TILE, iconKey, itemCategory, placeholderLetter } from '../logic/itemIcons.js';

export const STUMP_W = 6;
export const STUMP_H = 10;
export const STUMP_COLOR = 0x6b4a2f;
export const LOOT_ICON_PX = 24;

export class TokenFrames {
    /** @param {{registerTexture: Function, has: Function}} renderer */
    constructor(renderer) {
        this.renderer = renderer;
        this._known = new Map();
    }

    /**
     * A flat disc standing on the feet (centre `radius` above them), 1.5 px stroke. Returns {id, w, h} (the disc's own size, for picking).
     * The radius is rounded to whole px (a frame per distinct radius and colour pair).
     */
    disc(radius, fill, stroke) {
        const r = Math.max(2, Math.round(radius));
        const id = `$tok:disc:${r}:${fill.toString(16)}:${stroke.toString(16)}`;
        let rec = this._known.get(id);
        if (rec && this.renderer.has(id)) return rec;
        const size = 2 * r + 4;
        const c = makeCanvas(size, size);
        const g = c.getContext('2d');
        g.beginPath();
        g.arc(size / 2, size / 2, r - 0.75, 0, Math.PI * 2);
        g.fillStyle = rgbToCss(fill);
        g.fill();
        g.lineWidth = 1.5;
        g.strokeStyle = rgbToCss(stroke);
        g.stroke();
        this.renderer.registerTexture(id, c, { pivotX: size / 2, pivotY: size / 2 + r });
        rec = { id, w: 2 * r, h: 2 * r };
        this._known.set(id, rec);
        return rec;
    }

    /** The 6x10 stump a depleted resource node leaves. */
    stump() {
        const id = '$tok:stump';
        let rec = this._known.get(id);
        if (rec && this.renderer.has(id)) return rec;
        const c = makeCanvas(STUMP_W, STUMP_H);
        const g = c.getContext('2d');
        g.fillStyle = rgbToCss(STUMP_COLOR);
        g.fillRect(0, 0, STUMP_W, STUMP_H);
        this.renderer.registerTexture(id, c, { pivotX: STUMP_W / 2, pivotY: STUMP_H });
        rec = { id, w: STUMP_W, h: STUMP_H };
        this._known.set(id, rec);
        return rec;
    }

    /** A shot: a disc whose pivot is its CENTRE (the draw list lifts it 36 px above the ground point). `outline` < 0 = none. */
    shot(radius, color, outline) {
        const r = Math.max(1, Math.round(radius));
        const id = `$tok:shot:${r}:${color.toString(16)}:${outline < 0 ? 'n' : outline.toString(16)}`;
        let rec = this._known.get(id);
        if (rec && this.renderer.has(id)) return rec;
        const size = 2 * r + 4;
        const c = makeCanvas(size, size);
        const g = c.getContext('2d');
        g.beginPath();
        g.arc(size / 2, size / 2, r - 0.75, 0, Math.PI * 2);
        g.fillStyle = rgbToCss(color);
        g.fill();
        if (outline >= 0) {
            g.lineWidth = 1.5;
            g.strokeStyle = rgbToCss(outline);
            g.stroke();
        }
        this.renderer.registerTexture(id, c, { pivotX: size / 2, pivotY: size / 2 });
        rec = { id, w: 2 * r, h: 2 * r };
        this._known.set(id, rec);
        return rec;
    }

    /**
     * A loot token of LOOT_ICON_PX standing on its bottom centre: `bitmap` (the item's decoded icon, gui/render/iconStore.js) on a dark soft backing, or
     * while there is none a letter tile (the first letter of the name, bordered in the item's category colour: the same placeholder the windows draw).
     */
    loot(item, bitmap = null) {
        const key = iconKey(item);
        const cat = itemCategory(item);
        const id = bitmap && key ? `$tok:loot:${key}` : `$tok:loot:ph:${cat}:${placeholderLetter(item)}`;
        let rec = this._known.get(id);
        if (rec && this.renderer.has(id)) return rec;
        const n = LOOT_ICON_PX;
        const size = n + 4;
        const c = makeCanvas(size, size);
        const g = c.getContext('2d');
        // A dark soft backing so a pale picture stays readable on parchment.
        g.fillStyle = 'rgba(0,0,0,0.25)';
        g.beginPath();
        g.arc(size / 2, size / 2 + 1, n / 2, 0, Math.PI * 2);
        g.fill();
        if (bitmap && key) {
            const k = Math.min((n - 2) / bitmap.width, (n - 2) / bitmap.height);
            const w = bitmap.width * k;
            const h = bitmap.height * k;
            g.drawImage(bitmap, (size - w) / 2, (size - h) / 2 + 1, w, h);
        } else {
            const color = rgbToCss(CATEGORY_COLOR[cat]);
            // The gui tile's look (PLACEHOLDER_TILE) over a dark opaque backing: parchment is too light for the bare tint.
            g.beginPath();
            g.roundRect(2.5, 3.5, size - 5, size - 5, 4);
            g.fillStyle = 'rgba(20,18,14,0.85)';
            g.fill();
            g.globalAlpha = PLACEHOLDER_TILE.fillAlpha;
            g.fillStyle = color;
            g.fill();
            g.globalAlpha = 1;
            g.strokeStyle = color;
            g.lineWidth = PLACEHOLDER_TILE.borderWidth;
            g.stroke();
            g.font = `bold ${Math.round(n * PLACEHOLDER_TILE.letterRatio)}px system-ui,sans-serif`;
            g.textAlign = 'center';
            g.textBaseline = 'middle';
            g.fillStyle = color;
            g.fillText(placeholderLetter(item), size / 2, size / 2 + 1.5);
        }
        this.renderer.registerTexture(id, c, { pivotX: size / 2, pivotY: n + 2 });
        rec = { id, w: n, h: n };
        this._known.set(id, rec);
        return rec;
    }
}
