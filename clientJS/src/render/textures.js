// Texture registry: sprite frames by id (runtime atlas pages for small art, own textures for sheets), procedural textures (disc, blob
// shadow, white, tinted / composited halos cached per (art, colour)) and the text-plate cache (LRU by bytes). Owns every Pixi texture the
// renderer draws except the map tiles.
import { Texture, ImageSource, CanvasSource, Rectangle } from './pixiDeps.js';
import { ShelfPacker } from './atlasPacker.js';
import { TileCache } from '../bake/tileCache.js';
import { makeCanvas } from '../core/canvas.js';
import { rgbToCss } from '../core/color.js';
import { wrapText, fitSize } from './textWrap.js';

export const ATLAS_PAGE_PX = 1024;
const MAX_PAGES = 4;
const TEXT_CACHE_BYTES = 8 * 1024 * 1024;
/** The gui's font stack (theme.css --font) with colour-emoji fonts last, so item icons rasterise through the same path as text. */
export const GUI_FONT = '"Trebuchet MS", "Segoe UI", system-ui, -apple-system, Roboto, "Noto Sans", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"';
const DEFAULT_PLATE_STYLE = Object.freeze({ size: 12, color: 0xffffff, bold: true, stroke: 0x000000 });

function sizeOf(src) {
    return { w: src.width || src.videoWidth || 0, h: src.height || src.videoHeight || 0 };
}

function makeSource(src, resolution = 1) {
    return typeof ImageBitmap !== 'undefined' && src instanceof ImageBitmap
        ? new ImageSource({ resource: src, resolution, autoGarbageCollect: false })
        : new CanvasSource({ resource: src, resolution, autoGarbageCollect: false });
}

/** @typedef {{id: string, texture: any, w: number, h: number, px: number, py: number, page: number, x: number, y: number, origin: any, bytes: number}} Frame */

export class TextureRegistry {
    constructor() {
        /** @type {Map<string, Frame>} */
        this.frames = new Map();
        this.pages = []; // {canvas, ctx, source, packer, dirty}
        this._ownBytes = 0;
        this._text = new TileCache(TEXT_CACHE_BYTES);
        this._styles = new WeakMap();
        // Gui text records (acquireText) in use by a Label are pinned: trimText never evicts them.
        this._pinned = new Set();
        this._evictText = (rec, value) => {
            const key = rec.key !== undefined ? rec.key : rec.text;
            if (rec.owner && rec.owner.map.get(key) === rec) rec.owner.map.delete(key);
            rec.dead = true;
            this._pinned.delete(rec);
            value.texture.destroy(true);
        };
        this.stats = { atlasPages: 0, frames: 0, textCount: 0, textHits: 0, textMisses: 0 };
        /** Bumped whenever every text texture was dropped (clearText): holders of acquired records must acquire again. */
        this.textEpoch = 0;
        this._buildBuiltins();
    }

    // ---- frames -----------------------------------------------------------------------------------------------------------------

    /** The frame record for `id`, or undefined. */
    frame(id) { return this.frames.get(id); }
    has(id) { return this.frames.has(id); }

    _page(w, h) {
        for (let i = 0; i < this.pages.length; i++) {
            const pos = this.pages[i].packer.add(w, h);
            if (pos) return { index: i, pos };
        }
        if (this.pages.length >= MAX_PAGES) return null;
        const canvas = makeCanvas(ATLAS_PAGE_PX, ATLAS_PAGE_PX);
        const page = { canvas, ctx: canvas.getContext('2d'), source: new CanvasSource({ resource: canvas, autoGarbageCollect: false }), packer: new ShelfPacker(ATLAS_PAGE_PX, ATLAS_PAGE_PX, 2), dirty: false };
        this.pages.push(page);
        this.stats.atlasPages = this.pages.length;
        const pos = page.packer.add(w, h);
        return pos ? { index: this.pages.length - 1, pos } : null;
    }

    /**
     * Registers one image (ImageBitmap | canvas) as frame `id`. Small images are packed into the runtime atlas (and the bitmap is closed);
     * big ones get their own texture and keep the source. `pivotX/pivotY` (texels from the top-left, default bottom centre) is the point that
     * sits on the sprite's feet. Replaces an existing id.
     * @param {string} id
     * @param {ImageBitmap|HTMLCanvasElement|OffscreenCanvas} source
     * @param {{pivotX?: number, pivotY?: number, atlas?: boolean, crop?: {x: number, y: number, w: number, h: number}}} [opts]
     */
    registerTexture(id, source, opts = {}) {
        this.unregister(id);
        const { w: sw, h: sh } = sizeOf(source);
        const crop = opts.crop || { x: 0, y: 0, w: sw, h: sh };
        const w = crop.w;
        const h = crop.h;
        const px = opts.pivotX ?? w / 2;
        const py = opts.pivotY ?? h;
        const wantAtlas = opts.atlas !== false && w <= ATLAS_PAGE_PX / 2 && h <= ATLAS_PAGE_PX / 2;
        const slot = wantAtlas ? this._page(w + 2, h + 2) : null;
        /** @type {Frame} */
        let rec;
        if (slot) {
            const page = this.pages[slot.index];
            const x = slot.pos.x + 1;
            const y = slot.pos.y + 1;
            page.ctx.drawImage(source, crop.x, crop.y, w, h, x, y, w, h);
            page.dirty = true;
            rec = { id, texture: new Texture({ source: page.source, frame: new Rectangle(x, y, w, h) }), w, h, px, py, page: slot.index, x, y, origin: null, bytes: 0 };
            if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap && !opts.keepSource) source.close();
        } else {
            const src = makeSource(source);
            rec = { id, texture: new Texture({ source: src, frame: new Rectangle(crop.x, crop.y, w, h) }), w, h, px, py, page: -1, x: crop.x, y: crop.y, origin: source, bytes: sw * sh * 4 };
            this._ownBytes += rec.bytes;
        }
        this.frames.set(id, rec);
        this.stats.frames = this.frames.size;
        return rec;
    }

    /**
     * Registers a sprite sheet as ONE texture and `frames` as sub-rectangles of it: [{id, x, y, w, h, pivotX?, pivotY?}]. The sheet source is
     * kept (a lost GL context re-uploads from it).
     */
    registerSheet(sheetId, source, frames) {
        const { w: sw, h: sh } = sizeOf(source);
        const src = makeSource(source);
        const bytes = sw * sh * 4;
        this._ownBytes += bytes;
        for (const f of frames) {
            this.unregister(f.id);
            const rec = { id: f.id, texture: new Texture({ source: src, frame: new Rectangle(f.x, f.y, f.w, f.h) }), w: f.w, h: f.h, px: f.pivotX ?? f.w / 2, py: f.pivotY ?? f.h, page: -1, x: f.x, y: f.y, origin: source, bytes: 0, sheet: sheetId };
            this.frames.set(f.id, rec);
        }
        this._sheets = this._sheets || new Map();
        this._sheets.set(sheetId, { src, bytes, source });
        this.stats.frames = this.frames.size;
    }

    /** Frees a frame (an atlas region is NOT reclaimed: pages never evict). */
    unregister(id) {
        const rec = this.frames.get(id);
        if (!rec) return;
        this.frames.delete(id);
        if (rec.page < 0 && !rec.sheet) {
            this._ownBytes -= rec.bytes;
            rec.texture.destroy(true);
        } else {
            rec.texture.destroy(false);
        }
    }

    /** The drawable pixels of a frame: {src, sx, sy}. */
    _pixels(rec) {
        if (rec.page >= 0) return { src: this.pages[rec.page].canvas, sx: rec.x, sy: rec.y };
        return { src: rec.origin, sx: rec.x, sy: rec.y };
    }

    /**
     * Composites registered frames (pivots aligned, the first layer lowest) into a NEW frame `id`; a layer with `tint` is flattened to that
     * colour first (the silhouette / halo of the art). This is how a halo is made once per (art, colour) instead of per frame.
     * @param {string} id
     * @param {{id: string, tint?: number, alpha?: number}[]} layers
     */
    compose(id, layers) {
        const recs = layers.map((l) => this.frames.get(l.id));
        if (recs.some((r) => !r)) return null;
        let left = 0, right = 0, top = 0, bottom = 0;
        for (const r of recs) {
            left = Math.max(left, r.px);
            right = Math.max(right, r.w - r.px);
            top = Math.max(top, r.py);
            bottom = Math.max(bottom, r.h - r.py);
        }
        const W = Math.ceil(left + right);
        const H = Math.ceil(top + bottom);
        const out = makeCanvas(W, H);
        const ctx = out.getContext('2d');
        const tmp = makeCanvas(W, H);
        const tctx = tmp.getContext('2d');
        layers.forEach((l, i) => {
            const r = recs[i];
            const { src, sx, sy } = this._pixels(r);
            const dx = Math.round(left - r.px);
            const dy = Math.round(top - r.py);
            ctx.globalAlpha = l.alpha ?? 1;
            if (l.tint === undefined) {
                ctx.drawImage(src, sx, sy, r.w, r.h, dx, dy, r.w, r.h);
            } else {
                tctx.clearRect(0, 0, W, H);
                tctx.globalCompositeOperation = 'source-over';
                tctx.drawImage(src, sx, sy, r.w, r.h, dx, dy, r.w, r.h);
                tctx.globalCompositeOperation = 'source-in';
                tctx.fillStyle = rgbToCss(l.tint);
                tctx.fillRect(0, 0, W, H);
                ctx.drawImage(tmp, 0, 0);
            }
        });
        ctx.globalAlpha = 1;
        return this.registerTexture(id, out, { pivotX: left, pivotY: top });
    }

    /** The id of `baseId` flattened to `rgb`, created on first use. */
    tinted(baseId, rgb) {
        const id = `${baseId}#${rgb.toString(16)}`;
        if (!this.frames.has(id)) this.compose(id, [{ id: baseId, tint: rgb }]);
        return id;
    }

    /** Uploads atlas pages that changed since the last call (once per frame, before drawing). */
    flush() {
        for (const p of this.pages) {
            if (p.dirty) { p.dirty = false; p.source.update(); }
        }
    }

    // ---- procedural built-ins -----------------------------------------------------------------------------------------------------

    _buildBuiltins() {
        // White disc, 256 px, own texture: the AoE fill / flash, tinted by colour. Soft 1 px edge.
        const D = 256;
        const disc = makeCanvas(D, D);
        const dctx = disc.getContext('2d');
        dctx.fillStyle = '#fff';
        dctx.beginPath();
        dctx.arc(D / 2, D / 2, D / 2 - 1, 0, Math.PI * 2);
        dctx.fill();
        this.registerTexture('$disc', disc, { pivotX: D / 2, pivotY: D / 2, atlas: false });
        // Blob shadow: black, alpha 0.35 * (1 - smoothstep(0.35, 1, d / r)) as the Godot shader.
        const S = 64;
        const sh = makeCanvas(S, S);
        const sctx = sh.getContext('2d');
        const img = sctx.createImageData(S, S);
        for (let y = 0; y < S; y++) {
            for (let x = 0; x < S; x++) {
                const d = Math.hypot((x + 0.5) / (S / 2) - 1, (y + 0.5) / (S / 2) - 1);
                const t = Math.min(1, Math.max(0, (d - 0.35) / 0.65));
                const a = 0.35 * (1 - t * t * (3 - 2 * t));
                img.data[(y * S + x) * 4 + 3] = Math.round(a * 255);
            }
        }
        sctx.putImageData(img, 0, 0);
        this.registerTexture('$shadow', sh, { pivotX: S / 2, pivotY: S / 2 });
        // White 4x4 block cut from an 8x8 one, so bilinear edges stay white: the HP / MP bars.
        const wc = makeCanvas(8, 8);
        const wctx = wc.getContext('2d');
        wctx.fillStyle = '#fff';
        wctx.fillRect(0, 0, 8, 8);
        this.registerTexture('$white', wc, { crop: { x: 2, y: 2, w: 4, h: 4 }, pivotX: 0, pivotY: 0 });
    }

    // ---- text plates --------------------------------------------------------------------------------------------------------------

    /**
     * The cached texture of a plate's text: {texture, w, h} with w/h in CSS px (the texture is rasterised at size * uiScale * resolution).
     * Keyed by (text, style, quantised uiScale, resolution); style objects should be reused by the caller (the per-style map is a WeakMap).
     */
    plateText(text, style, uiScale, resolution) {
        const st = style || DEFAULT_PLATE_STYLE;
        const q = Math.round(uiScale * 20) / 20;
        let owner = this._styles.get(st);
        if (!owner || owner.q !== q || owner.res !== resolution) {
            owner = { q, res: resolution, map: new Map() };
            this._styles.set(st, owner);
        }
        let rec = owner.map.get(text);
        if (rec) {
            this._text.get(rec);
            this.stats.textHits++;
            return rec;
        }
        this.stats.textMisses++;
        const size = (st.size ?? 12) * q;
        const px = Math.max(6, Math.round(size * resolution));
        const font = `${st.bold === false ? '' : 'bold '}${px}px system-ui, "Segoe UI", Roboto, sans-serif`;
        const m = makeCanvas(1, 1).getContext('2d');
        m.font = font;
        const pad = Math.ceil(px * 0.2) + 1;
        const cw = Math.ceil(m.measureText(text).width) + pad * 2;
        const ch = Math.ceil(px * 1.25) + pad * 2;
        const canvas = makeCanvas(cw, ch);
        const ctx = canvas.getContext('2d');
        ctx.font = font;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(2, px * 0.22);
        ctx.strokeStyle = rgbToCss(st.stroke ?? 0x000000);
        ctx.strokeText(text, cw / 2, ch / 2 + px * 0.05);
        ctx.fillStyle = rgbToCss(st.color ?? 0xffffff);
        ctx.fillText(text, cw / 2, ch / 2 + px * 0.05);
        const texture = new Texture({ source: new CanvasSource({ resource: canvas, resolution, autoGarbageCollect: false }) });
        rec = { text, owner, texture, w: cw / resolution, h: ch / resolution };
        owner.map.set(text, rec);
        this._text.put(rec, rec, cw * ch * 4);
        return rec;
    }

    /** The per-style owner map of the text cache for a (style object, quantised uiScale, resolution) triple. */
    _ownerFor(st, q, resolution) {
        let owner = this._styles.get(st);
        if (!owner || owner.q !== q || owner.res !== resolution) {
            owner = { q, res: resolution, map: new Map() };
            this._styles.set(st, owner);
        }
        return owner;
    }

    /**
     * Text for the in-canvas gui (src/gui/render/label.js). Like plateText, but retained: the record is PINNED (never evicted, counted in
     * `refs`) until releaseText, so a Label that rasterised once keeps a live texture without touching the cache every frame.
     *
     * `style` should be a shared (interned) object: { size (UI px), color, bold, stroke (rgb | undefined), lineHeight (default 1.2), align
     * ('left' | 'center' | 'right', for multi-line text) }.
     * `maxWidth` (UI px, 0 = unlimited) wraps at spaces, `maxLines` (0 = unlimited) caps the lines with an ellipsis. Emoji work.
     * `fitMin` (UI px, 0 = off; needs a maxWidth): the text must fit the box with every word whole, so the font shrinks from `style.size`
     * down to `fitMin` (the record's `size` is the one used); only when even that is too big the over-wide word is cut with an ellipsis.
     * The record: { texture, w, h (the whole texture in UI px, incl. padding), padX, padY (UI px between the texture edge and the text box),
     * tw, th (the text box in UI px), lines, refs, dead }. The texture is rasterised at size x uiScale x resolution and carries
     * source.resolution = resolution x uiScale, so w / h are in UI px for a sprite inside the gui container (scaled by uiScale).
     */
    acquireText(text, style, uiScale, resolution, maxWidth = 0, maxLines = 0, fitMin = 0) {
        const st = style || DEFAULT_PLATE_STYLE;
        const q = Math.max(0.05, Math.round(uiScale * 20) / 20);
        const owner = this._ownerFor(st, q, resolution);
        const key = fitMin > 0 ? `${maxWidth}|${maxLines}|${fitMin}|${text}` : `${maxWidth}|${maxLines}|${text}`;
        let rec = owner.map.get(key);
        if (rec) {
            this._text.get(rec);
            this.stats.textHits++;
        } else {
            this.stats.textMisses++;
            rec = this._rasterise(String(text), st, q, resolution, maxWidth, maxLines, fitMin);
            rec.key = key;
            rec.owner = owner;
            owner.map.set(key, rec);
            this._text.put(rec, rec, rec.bytes);
        }
        rec.refs++;
        this._pinned.add(rec);
        return rec;
    }

    /** Gives a record from acquireText back; at zero references it becomes evictable again (and stays cached until the byte cap needs it). */
    releaseText(rec) {
        if (!rec || rec.refs <= 0) return;
        if (--rec.refs === 0) this._pinned.delete(rec);
    }

    _rasterise(text, st, q, resolution, maxWidth, maxLines, fitMin = 0) {
        let sizeUi = st.size ?? 12;
        const pxOf = (s) => Math.max(6, Math.round(s * q * resolution));
        const fontOf = (s) => `${st.bold ? 'bold ' : ''}${pxOf(s)}px ${st.font || GUI_FONT}`;
        const m = makeCanvas(1, 1).getContext('2d');
        const measure = (s) => m.measureText(s).width;
        const boxPx = maxWidth * q * resolution;
        // `fitMin` > 0: the text must fit the box with whole words, so the font shrinks (down to fitMin UI px) before anything is cut.
        if (fitMin > 0 && boxPx > 0) {
            sizeUi = fitSize(text, boxPx, maxLines, sizeUi, fitMin, (s) => { m.font = fontOf(s); return measure; });
        }
        const px = pxOf(sizeUi);
        const font = fontOf(sizeUi);
        m.font = font;
        const lines = wrapText(text, boxPx, maxLines, measure, !(fitMin > 0));
        let widest = 0;
        for (const l of lines) widest = Math.max(widest, measure(l));
        const strokeW = st.stroke === undefined ? 0 : Math.max(2, px * 0.22);
        const pad = Math.ceil(px * 0.12 + strokeW * 0.5) + 1;
        const lineH = px * (st.lineHeight ?? 1.2);
        const tw = Math.ceil(widest);
        const th = Math.ceil(lineH * lines.length);
        const cw = tw + pad * 2;
        const ch = th + pad * 2;
        const canvas = makeCanvas(cw, ch);
        // The texture is created BEFORE drawing: a CanvasSource with a fractional resolution re-assigns canvas.width from a float (59 / 0.91 * 0.91 is not
        // exactly 59), and assigning canvas.width CLEARS the canvas. On a blank canvas that is harmless.
        const r = resolution * q;
        const texture = new Texture({ source: new CanvasSource({ resource: canvas, resolution: r, autoGarbageCollect: false }) });
        const ctx = canvas.getContext('2d');
        ctx.font = font;
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.lineWidth = strokeW;
        ctx.strokeStyle = rgbToCss(st.stroke ?? 0);
        ctx.fillStyle = rgbToCss(st.color ?? 0xffffff);
        const align = st.align || 'left';
        ctx.textAlign = align;
        const x = align === 'center' ? pad + tw / 2 : align === 'right' ? pad + tw : pad;
        for (let i = 0; i < lines.length; i++) {
            const y = pad + lineH * (i + 0.5) + px * 0.04;
            if (strokeW > 0) ctx.strokeText(lines[i], x, y);
            ctx.fillText(lines[i], x, y);
        }
        return { text, texture, w: cw / r, h: ch / r, padX: pad / r, padY: pad / r, tw: tw / r, th: th / r, lines: lines.length, size: sizeUi, refs: 0, dead: false, bytes: cw * ch * 4 };
    }

    /** Evicts the oldest text textures beyond the byte cap (never the pinned ones). Call once per frame AFTER drawing. */
    trimText() {
        this._text.trim(this._pinned.size ? this._pinned : null, this._evictText);
        this.stats.textCount = this._text.size;
    }

    /** Drops every text plate (the resolution or uiScale changed a lot). */
    clearText() {
        this._text.clear(this._evictText);
        this._pinned.clear();
        this.textEpoch++;
        this.stats.textCount = 0;
    }

    /** Texture memory held here, bytes. */
    get bytes() {
        return this.pages.length * ATLAS_PAGE_PX * ATLAS_PAGE_PX * 4 + this._ownBytes + this._text.totalBytes;
    }

    destroy() {
        this.clearText();
        for (const rec of this.frames.values()) rec.texture.destroy(false);
        this.frames.clear();
        for (const p of this.pages) p.source.destroy();
        this.pages.length = 0;
        if (this._sheets) for (const s of this._sheets.values()) s.src.destroy();
    }
}
