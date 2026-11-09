// The Pixi (WebGL) implementation of WorldRenderer. Pixi is imported only through pixiDeps.js and only here under src/render/.
//
// Scene (one Pixi stage, drawn in this order):
//   groundWorld   map tiles (world coordinates under the camera transform)
//   vignette      one screen-sized multiply: the parchment frame (constants of parchment_frame.gdshaderinc), only over the ground
//   actorsWorld   markers (discs, rings, arcs) < shadows < bodies < flashes
//   plateLayer    name / HP / MP plates in screen space (UI px x uiScale)
//   gui           the in-canvas interface (src/gui): a Pixi render group in UI px, drawn after everything else (see "gui seam" below)
// Rules kept from the renderer spike: every display object is pooled and reused, nothing is created per frame, one tile upload per frame,
// text and ring geometry are cached, and the explicit GL upload happens at tile creation so decoded bitmaps are closed at once.
import { WebGLRenderer, Container, Sprite, Graphics, GraphicsContext, Texture, CanvasSource } from './pixiDeps.js';
import { Marker } from './drawlist.js';
import { TextureRegistry } from './textures.js';
import { makeCanvas } from '../core/canvas.js';
import { TileLayer, TileUploader } from './tileLayer.js';
import { ScaleController } from './scale.js';
import { MapSource } from '../bake/mapSource.js';
import { TileCache } from '../bake/tileCache.js';
import { perf } from '../perf/perf.js';
import { record, describe } from '../perf/errorLog.js';
import { guiScaleFor } from '../core/uiScale.js';
import { repairRenderGroups } from './renderGroupRepair.js';

const FRAME_RING = 120;
const RING_CTX_CAP = 300;
const SCALE_KEY = 'webrpg.renderScale';
// parchment_frame.gdshaderinc: scale (1, 0.8), smoothstep 0.18..0.72, strength 0.65, tint (0.70, 0.60, 0.45) at the corners.
const VIGNETTE = { sx: 1.0, sy: 0.8, start: 0.18, end: 0.72, strength: 0.65, tint: [0.70, 0.60, 0.45] };
const MIN_RING_PX = 2;
const SAFE_MIN_RUNG = 1;
/** A gui hidden after a draw failure is shown again after this long (and hidden again at once if it still fails). */
const GUI_RETRY_MS = 4000;
/** Smallest plate text in CSS px (the gui has its own floor): the plates follow the gui scale, which is small in a landscape phone. */
const PLATE_MIN_TEXT_CSS = 10;
const BAR_BACK = 0x000000;

function smoothstep(a, b, x) {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
}

function makeVignetteCanvas() {
    const N = 128;
    const c = makeCanvas(N, N);
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(N, N);
    for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
            const edge = Math.hypot(((x + 0.5) / N - 0.5) * VIGNETTE.sx, ((y + 0.5) / N - 0.5) * VIGNETTE.sy);
            const f = smoothstep(VIGNETTE.start, VIGNETTE.end, edge) * VIGNETTE.strength;
            const o = (y * N + x) * 4;
            for (let k = 0; k < 3; k++) img.data[o + k] = Math.round(255 * (1 - f * (1 - VIGNETTE.tint[k])));
            img.data[o + 3] = 255;
        }
    }
    ctx.putImageData(img, 0, 0);
    return c;
}

/**
 * What the GPU driver says about itself: version, vendor / renderer strings (through WEBGL_debug_renderer_info where the browser allows it),
 * texture limits. Read once; every call is wrapped (a WebView may throw on any of them). `gl` is the raw WebGL context.
 */
export function readGlInfo(gl, version) {
    const info = { type: version === 2 ? 'webgl2' : 'webgl', vendor: '?', renderer: '?', maxTextureSize: 0, maxTextureUnits: 0, glVersion: '?' };
    const get = (name) => { try { return gl.getParameter(gl[name]); } catch { return undefined; } };
    try {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        if (ext) {
            info.vendor = String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL));
            info.renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
        }
    } catch { /* masked */ }
    if (info.vendor === '?') info.vendor = String(get('VENDOR') ?? '?');
    if (info.renderer === '?') info.renderer = String(get('RENDERER') ?? '?');
    info.maxTextureSize = Number(get('MAX_TEXTURE_SIZE')) || 0;
    info.maxTextureUnits = Number(get('MAX_TEXTURE_IMAGE_UNITS')) || 0;
    info.glVersion = String(get('VERSION') ?? '?');
    return info;
}

/** A growable pool of display objects shown in order. */
class Pool {
    constructor(container, make, onHide) {
        this.container = container;
        this.make = make;
        this.onHide = onHide || null;
        this.items = [];
        this.shown = 0;
    }

    get(i) {
        let o = this.items[i];
        if (!o) {
            o = this.items[i] = this.make();
            this.container.addChild(o);
        }
        o.visible = true;
        return o;
    }

    end(n) {
        for (let i = n; i < this.shown; i++) {
            const o = this.items[i];
            o.visible = false;
            if (this.onHide) this.onHide(o);
        }
        this.shown = n;
    }
}

function percentile95(ring, n) {
    if (n === 0) return 0;
    const a = Float32Array.from(ring.subarray(0, n)).sort();
    return a[Math.min(n - 1, Math.floor(n * 0.95))];
}

export class PixiWorldRenderer {
    /** Use `createWorldRenderer`. */
    constructor(gl, canvas, opts) {
        this.gl = gl;
        this._canvas = canvas;
        this.parent = opts.parent;
        this.maxDpr = opts.maxDpr ?? 3;
        this.disposed = false;
        this.lost = false;
        this._w = 1;
        this._h = 1;
        this._dpr = 1;
        this.resolution = 1;
        this._sizeDirty = true;
        this._listeners = { resize: [], contextlost: [], contextrestored: [], predraw: [] };
        // gui seam: see setGuiMetrics / guiSize / setPaused below.
        this.paused = false;
        this.guiDirty = true;
        this._guiOffAt = 0;
        /** Set by the gui: called before a hidden gui is tried again (it re-fetches its textures). */
        this.onGuiRetry = null;
        this.guiDisabled = false; // true once a draw failure was traced to the gui (it is then hidden; the world keeps drawing)
        this._guiUiScale = 0; // 0 = follow guiScaleFor(w, h)
        this._guiSafeCss = { l: 0, t: 0, r: 0, b: 0 };
        this._guiSize = { uiW: 1, uiH: 1, scale: 1, safe: { l: 0, t: 0, r: 0, b: 0 } };

        this.registry = new TextureRegistry();
        this.uploader = new TileUploader(gl);
        this.mapSource = null;
        this.mapKind = 'none';
        this._origin = '';

        // Scene graph.
        this.stage = new Container();
        this.groundWorld = new Container();
        this.tiles = new TileLayer();
        this.groundWorld.addChild(this.tiles.container);
        this.vignette = new Sprite(new Texture({ source: new CanvasSource({ resource: makeVignetteCanvas(), autoGarbageCollect: false }) }));
        this.vignette.blendMode = 'multiply';
        this.actorsWorld = new Container();
        this.plateLayer = new Container();
        // The gui root: a render group (its instruction set is cached and rebuilt only when widgets are added / removed / change texture),
        // scaled by uiScale so its children are laid out in UI px; positioned at the window's top-left.
        this.gui = new Container({ isRenderGroup: true });
        this.stage.addChild(this.groundWorld, this.vignette, this.actorsWorld, this.plateLayer, this.gui);
        const exp = (typeof window !== 'undefined' && window.__exp) || {};
        for (const [name, node] of [['ground', this.groundWorld], ['vignette', this.vignette], ['actors', this.actorsWorld], ['plates', this.plateLayer], ['gui', this.gui]]) {
            if (Array.isArray(exp.hide) && exp.hide.includes(name)) node.visible = false;
        }

        const disc = this.registry.frame('$disc').texture;
        const shadow = this.registry.frame('$shadow').texture;
        const white = this.registry.frame('$white').texture;
        this._emptyCtx = new GraphicsContext();
        this._ringContexts = new TileCache(RING_CTX_CAP);
        this._ringByKey = new Map();
        this._evictRing = (ctx) => { this._ringByKey.delete(ctx._k); ctx.destroy(); };
        const centred = (tex, blend) => () => {
            const s = new Sprite(tex);
            s.anchor.set(0.5, 0.5);
            if (blend) s.blendMode = blend;
            return s;
        };
        const hideGraphics = (g) => { g._r = -1; };
        const layer = () => { const c = new Container(); this.actorsWorld.addChild(c); return c; };
        this.pools = {
            discs: new Pool(layer(), centred(disc)),
            rings: new Pool(layer(), () => new Graphics(this._emptyCtx), hideGraphics),
            arcs: new Pool(layer(), () => new Graphics(this._emptyCtx), hideGraphics),
            shadows: new Pool(layer(), centred(shadow)),
            bodies: new Pool(layer(), () => new Sprite()),
            flashes: new Pool(layer(), centred(disc, 'add')),
            plates: new Pool(this.plateLayer, () => new Sprite(white)),
        };
        this._white = white;
        this._p = { x: 0, y: 0 };

        // Frame statistics.
        this._ring = new Float32Array(FRAME_RING);
        this._cpu = new Float32Array(FRAME_RING);
        this._ringN = 0;
        this._ringI = 0;
        this._last = 0;
        this._draws = 0;
        this._lastDraws = 0;
        this._frames = 0;
        this._lastCpu = -1;
        this.contextLosses = 0;
        this.contextRestores = 0;
        this._view = { x: 0, y: 0, w: 1, h: 1 };
        // Failures are isolated per pass and per item: one bad item must not stop the map or the other items. Counted here, shown by the debug panel.
        this.errors = { total: 0, byStage: {}, lastError: '', lastStage: '' };
        this._frameFailed = false;
        this.framesFailed = 0;
        /** Test hook (perf/debugPanel.js 'break-render'): the named stage throws every frame. */
        this.forceFail = '';
        this._glInfo = null;

        const strong = (navigator.deviceMemory ?? 4) >= 4 && (navigator.hardwareConcurrency ?? 4) >= 6;
        let remembered = null;
        try { const v = parseFloat(localStorage.getItem(SCALE_KEY)); if (v > 0) remembered = v; } catch { /* storage blocked */ }
        this.fixedScale = opts.fixedScale || 0;
        // Safe GL (perf/safeGl.js): the ladder starts at rung 1 and stays there or lower, the remembered rung is ignored. The context options
        // (preserveDrawingBuffer, no antialias) are applied in createPixiRenderer.
        this.safe = Boolean(opts.safe);
        this._minRung = this.safe ? SAFE_MIN_RUNG : 0;
        // A strong device always starts at full density: a rung remembered from an earlier, loaded run (a dev server compiling, a heavy tab) made the
        // whole canvas soft for the first ~30 s until the controller climbed back. Only a weak device restores the rung it settled on.
        this.scaleCtl = new ScaleController({ dpr: Math.min(window.devicePixelRatio || 1, this.maxDpr), strong, remembered: this.fixedScale || this.safe || strong ? null : remembered, minRung: this._minRung });

        if (opts.countDraws) this._countDraws();
        this._onLost = (e) => {
            e.preventDefault();
            this.lost = true;
            this.contextLosses++;
            record('error', 'WebGL context lost');
            this._emit('contextlost');
        };
        this._onRestored = () => {
            // Pixi has already re-created its GL state. Tile textures came from bitmaps we closed: drop them, the next frames fetch the
            // visible ones again. Atlas pages, sheets, text and ring geometry re-upload from their retained sources.
            if (this.mapSource) this.mapSource.reset();
            this.lost = false;
            this.contextRestores++;
            record('warn', 'WebGL context restored');
            this._emit('contextrestored');
        };
        canvas.addEventListener('webglcontextlost', this._onLost);
        canvas.addEventListener('webglcontextrestored', this._onRestored);
        this._ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { this._sizeDirty = true; }) : null;
        if (this._ro) this._ro.observe(this.parent);
        this._onWinResize = () => { this._sizeDirty = true; };
        window.addEventListener('resize', this._onWinResize);
        this._applySize();
        perf.attach(() => this.stats());
    }

    get width() { return this._w; }
    get height() { return this._h; }
    get canvas() { return this._canvas; }

    // ---- events -----------------------------------------------------------------------------------------------------------------

    on(event, fn) {
        const list = this._listeners[event];
        if (!list) throw new Error(`unknown event ${event}`);
        list.push(fn);
        return () => { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); };
    }

    _emit(event, a, b) {
        for (const fn of this._listeners[event]) fn(a, b);
    }

    // ---- size / resolution ------------------------------------------------------------------------------------------------------

    _applySize() {
        this._sizeDirty = false;
        const w = Math.max(1, this.parent.clientWidth);
        const h = Math.max(1, this.parent.clientHeight);
        const dpr = window.devicePixelRatio || 1;
        if (dpr !== this._dpr) {
            // The screen changed (browser zoom, another monitor): the ladder depends on dpr, so start it again.
            if (this._dpr !== 1 || this._canvasSized) this.scaleCtl = new ScaleController({ dpr: Math.min(dpr, this.maxDpr), strong: true, minRung: this._minRung });
            this._dpr = dpr;
        }
        const res = Math.min(this.fixedScale || this.scaleCtl.scale, Math.min(dpr, this.maxDpr));
        if (w === this._w && h === this._h && res === this.resolution && this._canvasSized) return;
        const resChanged = res !== this.resolution;
        this._w = w;
        this._h = h;
        this.resolution = res;
        this._canvasSized = true;
        this.gl.resize(w, h, res);
        this._canvas.style.width = '100%';
        this._canvas.style.height = '100%';
        this.vignette.width = w;
        this.vignette.height = h;
        if (resChanged) this.registry.clearText();
        this._updateGuiSize();
        this._emit('resize', w, h);
    }

    _setScale(scale) {
        try { localStorage.setItem(SCALE_KEY, String(scale)); } catch { /* storage blocked */ }
        this._sizeDirty = true;
    }

    // ---- map ----------------------------------------------------------------------------------------------------------------------

    async setMap(mapId, opts = {}) {
        if (this.mapSource) this.mapSource.reset();
        this._origin = opts.origin ?? '';
        const src = new MapSource({
            origin: this._origin,
            mapId,
            uploader: this.uploader,
            forceFlat: opts.forceFlat,
            fetchFn: opts.fetchFn,
            onEvent: (name) => perf.mark(name),
        });
        this.mapSource = src;
        const kind = await src.open();
        if (this.mapSource === src && src.kind !== 'none') {
            if (!(window.__exp && window.__exp.clear)) this.gl.background.color = src.outerColor;
            this.mapKind = src.kind;
        }
        return kind;
    }

    // ---- registry passthrough ---------------------------------------------------------------------------------------------------

    registerTexture(id, source, opts) { return this.registry.registerTexture(id, source, opts); }
    registerSheet(sheetId, source, frames) { return this.registry.registerSheet(sheetId, source, frames); }
    unregister(id) { this.registry.unregister(id); }
    has(id) { return this.registry.has(id); }
    tinted(baseId, rgb) { return this.registry.tinted(baseId, rgb); }
    compose(id, layers) { return this.registry.compose(id, layers); }

    // ---- drawing ----------------------------------------------------------------------------------------------------------------

    /** Draws one frame from a DrawList. Returns false while the GL context is lost (nothing is drawn) or when the final draw call failed. */
    render(dl) {
        if (this.disposed || this.paused) return false;
        if (this.lost) {
            // Some WebViews never fire webglcontextrestored: if the context is usable again, carry on as if it had been restored.
            let usable = false;
            try { usable = !this.gl.gl.isContextLost(); } catch { /* keep waiting */ }
            if (!usable) return false;
            this._onRestored();
        }
        const t0 = performance.now();
        if (this._last) {
            const dt = t0 - this._last;
            this._ring[this._ringI] = dt;
            this._ringI = (this._ringI + 1) % FRAME_RING;
            if (this._ringN < FRAME_RING) this._ringN++;
            if (!this.fixedScale && !document.hidden) {
                const ns = this.scaleCtl.frame(dt, t0, this._lastCpu);
                if (ns) this._setScale(ns);
            }
        }
        this._last = t0;
        this._frameFailed = false;
        if (this._sizeDirty) this._pass('size', this._applySize);

        const cam = dl.camera;
        const s = cam.zoom * cam.uiScale;
        const res = this.resolution;
        const tx = this._w * 0.5 - cam.x * s;
        const ty = this._h * 0.5 - cam.y * s;
        this.groundWorld.position.set(tx, ty);
        this.groundWorld.scale.set(s, s);
        this.actorsWorld.position.set(tx, ty);
        this.actorsWorld.scale.set(s, s);

        // Every pass is its own failure domain: a throwing map pass still lets the entities draw, a bad plate still lets the bodies draw.
        this._pass('map', this._mapPass, cam, s, res);
        this._pass('markers', this._markers, dl.markers, s);
        this._pass('shadows', this._shadows, dl.shadows);
        this._pass('bodies', this._bodies, dl.bodies);
        this._pass('flashes', this._flashes, dl.flashes);
        this._pass('plates', this._plates, dl.plates, cam, s, res);
        this._pass('flush', this._flush);
        this._pass('gui', this._guiPass);

        this._draws = 0;
        const drawn = this._pass('draw', this._draw);
        this._lastDraws = this._draws;
        this._pass('trim', this._trim);
        if (this._frameFailed) this.framesFailed++;

        const cpu = performance.now() - t0;
        this._lastCpu = cpu;
        this._cpu[this._frames % FRAME_RING] = cpu;
        if (!drawn) return false;
        if (this._frames++ === 0) {
            perf.mark('first-draw');
            requestAnimationFrame(() => requestAnimationFrame(() => perf.mark('first-frame')));
        }
        return true;
    }

    /** Runs one pass of the frame; a throw is counted and reported, never propagated. Returns whether it completed. No closures: the frame allocates nothing. */
    _pass(stage, fn, a, b, c, d) {
        try {
            if (this.forceFail === stage) throw new Error(`forced failure in ${stage}`);
            fn.call(this, a, b, c, d);
            return true;
        } catch (e) {
            this._fail(stage, e);
            return false;
        }
    }

    /** Counts one failure (a whole pass, or one item of it) and records it (the log merges identical messages). */
    _fail(stage, e) {
        this._frameFailed = true;
        const err = this.errors;
        err.total++;
        err.byStage[stage] = (err.byStage[stage] || 0) + 1;
        err.lastStage = stage;
        err.lastError = describe(e);
        record('error', `render ${stage}: ${err.lastError}`);
    }

    _mapPass(cam, s, res) {
        if (!this.mapSource) return;
        const v = this._view;
        v.w = this._w / s;
        v.h = this._h / s;
        v.x = cam.x - v.w * 0.5;
        v.y = cam.y - v.h * 0.5;
        const drawn = this.mapSource.update(v, s * res);
        this.tiles.sync(drawn, this.mapSource.drawnCount);
        if (this.mapSource.kind !== this.mapKind && this.mapSource.kind !== 'none') {
            this.mapKind = this.mapSource.kind;
            if (!(window.__exp && window.__exp.clear)) this.gl.background.color = this.mapSource.outerColor;
        }
    }

    _flush() {
        this.registry.flush();
    }

    _draw() {
        // A gui that was hidden after a failure gets another chance now and then (what broke it may be gone: a rescale, a rebuilt widget).
        if (this.guiDisabled && performance.now() - this._guiOffAt > GUI_RETRY_MS) {
            this.guiDisabled = false;
            if (this.onGuiRetry) {
                try { this.onGuiRetry(); } catch (e) { record('warn', `gui refresh: ${describe(e)}`); }
            }
            this._mountGui(true);
        }
        try {
            this.gl.render({ container: this.stage });
            this.guiDirty = false;
        } catch (e) {
            // A throw half way leaves Pixi's render groups unusable (stale update lists): put them right, or every later frame fails too.
            repairRenderGroups(this.stage);
            // A failing frame with a gui in it: retry once without the gui. If that works the gui is the culprit: it stays off (the world keeps
            // drawing, the debug panel shows the error) until a later retry; if it does not, the world is the culprit and the gui comes back.
            if (!this.gui.parent || this.guiDisabled) throw e;
            this._mountGui(false);
            try {
                this.gl.render({ container: this.stage });
            } catch (e2) {
                repairRenderGroups(this.stage);
                this._mountGui(true);
                // Keep the first error too: the retry's own error is often just the debris of the first.
                record('error', `render draw (first error): ${describe(e)}`);
                throw e2;
            }
            this.guiDisabled = true;
            this._guiOffAt = performance.now();
            this._fail('gui-draw', e);
        }
    }

    /**
     * Takes the gui out of the stage / puts it back (last, drawn on top). `gui.visible = false` is not enough to keep a broken gui out of a
     * frame: Pixi still updates the render groups of hidden children, and that is where a destroyed texture throws.
     */
    _mountGui(on) {
        const g = this.gui;
        if (on) {
            if (g.parent !== this.stage) this.stage.addChild(g);
        } else if (g.parent) {
            g.parent.removeChild(g);
        }
    }

    // ---- gui seam ------------------------------------------------------------------------------------------------------------------
    // The in-canvas interface (src/gui) lives in `renderer.gui`, a Container (render group) drawn AFTER everything else with the stage's CSS-px
    // coordinates scaled by uiScale, so widgets are positioned in UI px with (0, 0) at the window's top-left. (Stage units are CSS px: Pixi
    // multiplies by the render resolution itself, so the container scale is uiScale, not uiScale x resolution; textures made for the gui carry
    // source.resolution = resolution x uiScale so they come out in UI px.) The gui is drawn as part of every render(); `guiDirty` /
    // `renderGui()` exist for a host whose world loop is stopped.

    _guiPass() {
        this._emit('predraw');
    }

    _updateGuiSize() {
        const scale = this._guiUiScale > 0 ? this._guiUiScale : guiScaleFor(this._w, this._h);
        const c = this._guiSafeCss;
        const g = this._guiSize;
        g.scale = scale;
        g.uiW = this._w / scale;
        g.uiH = this._h / scale;
        g.safe.l = c.l / scale;
        g.safe.t = c.t / scale;
        g.safe.r = c.r / scale;
        g.safe.b = c.b / scale;
        this.gui.scale.set(scale, scale);
        this.gui.position.set(0, 0);
        this.guiDirty = true;
    }

    /**
     * Pins the gui's scale and safe-area insets (the HUD viewport's numbers: ui/viewport.js, which also freezes the height while a soft keyboard is
     * up). `uiScale` 0 = follow guiScaleFor(w, h). `safe` = {l, t, r, b} in CSS px. Call from the gui's resize; cheap.
     */
    setGuiMetrics(uiScale, safe) {
        this._guiUiScale = Number(uiScale) > 0 ? Number(uiScale) : 0;
        const c = this._guiSafeCss;
        c.l = safe && safe.l > 0 ? safe.l : 0;
        c.t = safe && safe.t > 0 ? safe.t : 0;
        c.r = safe && safe.r > 0 ? safe.r : 0;
        c.b = safe && safe.b > 0 ? safe.b : 0;
        this._updateGuiSize();
    }

    /**
     * The gui's coordinate space: { uiW, uiH, scale, safe: {l, t, r, b} } - the window in UI px, CSS px per UI px, and the Telegram / device
     * safe-area insets in UI px. The SAME object is returned every time and updated in place; copy what you keep.
     */
    guiSize() {
        return this._guiSize;
    }

    /** Asks for a frame with the current gui even if the world does not render (see renderGui). Cheap; call on any gui change. */
    markGuiDirty() {
        this.guiDirty = true;
    }

    /** For a host whose world loop is stopped: draws the stage again only when the gui changed. Returns whether it drew. */
    renderGui() {
        if (!this.guiDirty || this.disposed || this.paused || this.lost) return false;
        return this._pass('gui', this._guiPass) && this._pass('draw', this._draw);
    }

    /**
     * Stops (true) / resumes (false) frame submission: render() returns false at once and the canvas keeps its last image. The debug panel (a DOM
     * overlay) needs this: a DOM element above a continuously repainted canvas makes the canvas vanish in Telegram's Android WebView (D21).
     */
    setPaused(on) {
        const v = Boolean(on);
        if (v === this.paused) return;
        this.paused = v;
        if (!v) {
            this._last = 0; // the pause is not a slow frame: keep it out of the DPR ladder
            this.guiDirty = true;
        }
    }

    _trim() {
        this.registry.trimText();
        this._ringContexts.trim(null, this._evictRing);
    }

    _ringContext(r, w, progress) {
        const key = `${r}|${w}|${progress}`;
        let ctx = this._ringByKey.get(key);
        if (!ctx) {
            ctx = new GraphicsContext();
            ctx._k = key;
            if (progress > 0) ctx.arc(0, 0, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
            else ctx.circle(0, 0, r);
            ctx.stroke({ width: w, color: 0xffffff });
            this._ringByKey.set(key, ctx);
            this._ringContexts.put(ctx, ctx, 1);
        }
        return ctx;
    }

    _stroke(g, it, s, arc) {
        let w = Math.max(it.width || MIN_RING_PX, MIN_RING_PX / s);
        w = Math.round(w * 4) / 4;
        const r = it.radius < 64 ? Math.round(it.radius * 2) / 2 : Math.round(it.radius);
        const p = arc ? Math.round(Math.min(1, Math.max(0, it.progress || 0)) * 64) / 64 : 0;
        if (g._r !== r || g._w !== w || g._p !== p) {
            g._r = r; g._w = w; g._p = p;
            g.context = this._ringContext(r, w, p);
        }
        this._ringContexts.get(g.context); // keep the geometry of a drawn ring from ageing out
        g.position.set(it.x, it.y);
        g.tint = it.color;
        g.alpha = it.alpha ?? 1;
    }

    _markers(list, s) {
        const P = this.pools;
        let nd = 0, nr = 0, na = 0;
        for (let i = 0; i < list.length; i++) {
            const it = list[i];
            let obj = null;
            try {
                if (it.kind === Marker.DISC) {
                    const sp = obj = P.discs.get(nd++);
                    sp.position.set(it.x, it.y);
                    const k = (it.radius * 2) / 256;
                    sp.scale.set(k, k);
                    sp.tint = it.color;
                    sp.alpha = it.alpha ?? 1;
                } else if (it.kind === Marker.RING) {
                    this._stroke(obj = P.rings.get(nr++), it, s, false);
                } else if (it.kind === Marker.ARC) {
                    if (!(it.progress > 0)) continue;
                    this._stroke(obj = P.arcs.get(na++), it, s, true);
                }
            } catch (e) {
                if (obj) obj.visible = false;
                this._fail('markers', e);
            }
        }
        P.discs.end(nd);
        P.rings.end(nr);
        P.arcs.end(na);
    }

    _shadows(list) {
        const pool = this.pools.shadows;
        for (let i = 0; i < list.length; i++) {
            const it = list[i];
            const sp = pool.get(i);
            try {
                sp.position.set(it.x, it.y);
                const k = (it.r * 2) / 64;
                sp.scale.set(k, k);
                sp.alpha = it.alpha ?? 1;
            } catch (e) {
                sp.visible = false;
                this._fail('shadows', e);
            }
        }
        pool.end(list.length);
    }

    _bodies(list) {
        const pool = this.pools.bodies;
        const reg = this.registry;
        for (let i = 0; i < list.length; i++) {
            const it = list[i];
            const sp = pool.get(i);
            try {
                let rec = reg.frames.get(it.frame);
                if (rec) {
                    if (sp._rec !== rec) {
                        sp._rec = rec;
                        sp.texture = rec.texture;
                        sp.anchor.set(rec.px / rec.w, rec.py / rec.h);
                    }
                    const k = it.scale || 1;
                    sp.scale.set(it.flip ? -k : k, k);
                    sp.position.set(it.x, it.y);
                } else {
                    // Placeholder while the art loads: a disc standing on the feet.
                    rec = reg.frames.get('$disc');
                    if (sp._rec !== rec) {
                        sp._rec = rec;
                        sp.texture = rec.texture;
                        sp.anchor.set(0.5, 1);
                    }
                    const k = 20 / 256;
                    sp.scale.set(k, k);
                    sp.position.set(it.x, it.y);
                }
                sp.tint = it.tint ?? 0xffffff;
                sp.alpha = it.alpha ?? 1;
            } catch (e) {
                sp.visible = false;
                this._fail('bodies', e);
            }
        }
        pool.end(list.length);
    }

    _flashes(list) {
        const pool = this.pools.flashes;
        for (let i = 0; i < list.length; i++) {
            const it = list[i];
            const sp = pool.get(i);
            try {
                sp.position.set(it.x, it.y);
                const k = (it.radius * 2) / 256;
                sp.scale.set(k, k);
                sp.tint = it.color;
                sp.alpha = it.alpha ?? 1;
            } catch (e) {
                sp.visible = false;
                this._fail('flashes', e);
            }
        }
        pool.end(list.length);
    }

    _plates(list, cam, s, res) {
        const pool = this.pools.plates;
        // Plates are HUD: sized like the gui (the 1080 x 1920 frame fitted into the window), not like the world. Only the distance up to the head follows the
        // body (`dyBody`, world scale), so the plate sits on the head at every zoom. Text keeps a legibility floor like the gui's.
        const world = cam.uiScale;
        const ui = this._guiSize.scale;
        const hw = this._w * 0.5;
        const hh = this._h * 0.5;
        let n = 0;
        for (let i = 0; i < list.length; i++) {
            const it = list[i];
            const back = pool.get(n++);
            const hp = pool.get(n++);
            const mp = pool.get(n++);
            const txt = pool.get(n++);
            try {
                const alpha = it.alpha ?? 1;
                // No pixel snapping: the plate moves with exactly the same sub-pixel position as the body and the ground, so nothing hops
                // against the smoothly scrolling map while the camera moves.
                const cx = (it.x - cam.x) * s + hw + it.ox * ui;
                const y = (it.y - cam.y) * s + hh + it.dyBody * world + it.dy * ui;
                const hasBars = it.hp !== undefined && it.hp >= 0;
                const barW = (it.barW ?? 40) * ui;
                const barH = (it.barH ?? 4) * ui;
                const hasMp = hasBars && it.mp !== undefined && it.mp >= 0;
                if (hasBars) {
                    const mpH = hasMp ? Math.max(1, Math.round(barH * 0.75)) : 0;
                    const border = Math.max(1, ui);
                    const left = cx - barW * 0.5;
                    this._rect(back, left - border, y - border, barW + border * 2, barH + mpH + border * 2, BAR_BACK, 0.6 * alpha);
                    this._rect(hp, left, y, barW * Math.min(1, it.hp), barH, it.hpColor ?? 0x3fbf3f, alpha);
                    if (hasMp) this._rect(mp, left, y + barH, barW * Math.min(1, it.mp), mpH, it.mpColor ?? 0x3f7fdf, alpha);
                    else mp.visible = false;
                } else {
                    back.visible = false; hp.visible = false; mp.visible = false;
                }
                if (it.text) {
                    // The text texture is built here on a cache miss (a canvas + font measure): the likeliest thing to fail on a strange WebView.
                    const rec = this.registry.plateText(it.text, it.style, Math.max(ui, PLATE_MIN_TEXT_CSS / ((it.style && it.style.size) || 12)), res);
                    if (txt._tex !== rec.texture) {
                        txt._tex = rec.texture;
                        txt.texture = rec.texture;
                        txt.anchor.set(0.5, 1);
                        txt.scale.set(1, 1);
                        txt.tint = 0xffffff;
                    }
                    txt.position.set(cx, hasBars ? y - 1 : y);
                    txt.alpha = alpha;
                } else {
                    txt.visible = false;
                }
            } catch (e) {
                back.visible = false; hp.visible = false; mp.visible = false; txt.visible = false;
                this._fail('plates', e);
            }
        }
        pool.end(n);
    }

    _rect(sp, x, y, w, h, color, alpha) {
        sp.position.set(x, y);
        sp.scale.set(w / 4, h / 4);
        sp.tint = color;
        sp.alpha = alpha;
    }

    // ---- stats / debug ----------------------------------------------------------------------------------------------------------

    _countDraws() {
        const g = this.gl.gl;
        const self = this;
        const wrap = (name, n) => {
            const o = g[name].bind(g);
            g[name] = n === 4
                ? function (a, b, c, d) { self._draws++; return o(a, b, c, d); }
                : function (a, b, c, d, e) { self._draws++; return o(a, b, c, d, e); };
        };
        wrap('drawElements', 4);
        wrap('drawArrays', 3);
        wrap('drawElementsInstanced', 5);
        wrap('drawArraysInstanced', 4);
    }

    /** Counters for the perf overlay and tests. */
    stats() {
        const n = this._ringN;
        let sum = 0;
        for (let i = 0; i < n; i++) sum += this._ring[i];
        const avg = n ? sum / n : 0;
        const cn = Math.min(this._frames, FRAME_RING);
        let cs = 0;
        for (let i = 0; i < cn; i++) cs += this._cpu[i];
        const ms = this.mapSource ? this.mapSource.stats : null;
        const mem = typeof performance !== 'undefined' ? performance.memory : null;
        const MiB = 1024 * 1024;
        return {
            fps: avg ? 1000 / avg : 0,
            frameAvg: avg,
            frameP95: percentile95(this._ring, n),
            cpuAvg: cn ? cs / cn : 0,
            cpuP95: percentile95(this._cpu, cn),
            drawCalls: this._lastDraws,
            tilesResident: ms ? ms.resident : 0,
            tilesDrawn: ms ? ms.drawn : 0,
            lod: ms ? ms.lod : -1,
            tileMiB: (ms ? ms.residentBytes : 0) / MiB,
            textureMiB: ((ms ? ms.residentBytes : 0) + this.registry.bytes) / MiB,
            heapMiB: mem ? mem.usedJSHeapSize / MiB : undefined,
            scale: this.resolution,
            dpr: this._dpr,
            contextLosses: this.contextLosses,
            mapKind: this.mapKind,
            atlasPages: this.registry.pages.length,
            textPlates: this.registry.stats.textCount,
            loaderInFlight: this.mapSource && this.mapSource.map ? this.mapSource.map.loader.inFlight : 0,
            frames: this._frames,
            width: this._w,
            height: this._h,
        };
    }

    /**
     * Everything the debug panel (perf/debugPanel.js) shows about the renderer: GPU strings and limits, the canvas as the browser lays it out
     * against what we sized it to, the DPR ladder, the map and tile counters, the failure counters. Plain data; every part is guarded.
     */
    diagnostics() {
        const canvas = this._canvas;
        const out = {};
        try {
            if (!this._glInfo) this._glInfo = readGlInfo(this.gl.gl, this.gl.context && this.gl.context.webGLVersion);
            out.gl = this._glInfo;
            out.contextLost = this.gl.gl.isContextLost();
        } catch (e) {
            out.gl = { error: describe(e) };
        }
        // The context as the browser actually granted it (what was asked for is not always what a WebView gives).
        try {
            const g = this.gl.gl;
            out.context = { attributes: { ...g.getContextAttributes() }, drawingBuffer: { w: g.drawingBufferWidth, h: g.drawingBufferHeight }, lost: g.isContextLost(), safe: this.safe };
        } catch (e) {
            out.context = { error: describe(e), safe: this.safe };
        }
        out.lostFlag = this.lost;
        out.contextLosses = this.contextLosses;
        out.contextRestores = this.contextRestores;
        let rect = null;
        try { const r = canvas.getBoundingClientRect(); rect = { x: r.left, y: r.top, w: r.width, h: r.height }; } catch { /* detached */ }
        out.canvas = {
            cssRect: rect,
            styleSize: `${canvas.style.width} x ${canvas.style.height}`,
            backing: { w: canvas.width, h: canvas.height },
            parent: { w: this.parent.clientWidth, h: this.parent.clientHeight },
            renderer: { w: this._w, h: this._h },
        };
        out.scale = {
            resolution: this.resolution,
            dpr: this._dpr,
            maxDpr: this.maxDpr,
            fixed: this.fixedScale,
            minRung: this._minRung,
            ladder: this.scaleCtl.ladder.slice(),
            rung: this.scaleCtl.rung,
            frameIntervalMs: Math.round(this.scaleCtl.interval * 10) / 10,
        };
        const ms = this.mapSource;
        const loader = ms && ms.map ? ms.map.loader : null;
        const mst = ms && ms.map ? ms.map.stats : null;
        out.map = {
            kind: this.mapKind,
            sourceKind: ms ? ms.kind : 'none',
            tiles: loader && mst ? {
                requested: loader.stats.requests,
                decoded: loader.stats.completed,
                uploaded: mst.uploads,
                failed: loader.stats.failures,
                uploadFailed: mst.uploadFailures,
                timedOut: loader.stats.timeouts,
                cancelled: loader.stats.cancelled,
                inFlight: loader.inFlight,
                queued: loader.queued,
                resident: mst.resident,
                drawn: mst.drawn,
                lod: mst.lod,
                lastError: loader.stats.lastError || mst.lastError,
            } : null,
            upload: this.uploader.policy.stats,
        };
        out.draw = {
            framesDrawn: this._frames,
            framesFailed: this.framesFailed,
            errors: this.errors.total,
            byStage: { ...this.errors.byStage },
            lastError: this.errors.lastError,
            lastStage: this.errors.lastStage,
            forceFail: this.forceFail,
            draws: this._lastDraws,
        };
        out.registry = { ...this.registry.stats, textureMiB: Math.round((this.registry.bytes / (1024 * 1024)) * 10) / 10 };
        return out;
    }

    /** Test hook (`?perf=1` pages): drops the GL context; Pixi restores it shortly after. */
    debugLoseContext() {
        this.gl.context.forceContextLoss();
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this._canvas.removeEventListener('webglcontextlost', this._onLost);
        this._canvas.removeEventListener('webglcontextrestored', this._onRestored);
        window.removeEventListener('resize', this._onWinResize);
        if (this._ro) this._ro.disconnect();
        if (this.mapSource) this.mapSource.reset();
        this.registry.destroy();
        this.gl.destroy();
        this._canvas.remove();
    }
}

/**
 * Creates the renderer inside `opts.parent` (it appends and owns a canvas). Throws Error('WEBGL_UNAVAILABLE') when there is no WebGL.
 * @param {{parent: HTMLElement, maxDpr?: number, countDraws?: boolean, fixedScale?: number, safe?: boolean}} opts fixedScale: pin the render
 *   resolution (tests, demos); safe: the conservative configuration of perf/safeGl.js (preserveDrawingBuffer on, antialias off, ladder from rung 1)
 */
export async function createPixiRenderer(opts) {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none';
    opts.parent.appendChild(canvas);
    const gl = new WebGLRenderer();
    perf.mark('renderer-init');
    try {
        await gl.init({
            canvas,
            width: Math.max(1, opts.parent.clientWidth),
            height: Math.max(1, opts.parent.clientHeight),
            resolution: 1,
            autoDensity: false,
            antialias: false, // already off in the normal configuration; the safe one keeps it off on purpose
            preserveDrawingBuffer: Boolean(opts.safe) || Boolean(window.__exp && window.__exp.preserve),
            backgroundColor: (window.__exp && window.__exp.clear) || 0xa9925e,
            powerPreference: (window.__exp && window.__exp.power) || 'high-performance',
            preferWebGLVersion: (window.__exp && window.__exp.webgl) || 2,
            textureGCActive: true, // the default; passing it avoids Pixi 8.22's deprecated TextureGCSystem path
            gcActive: false, // we destroy tiles, text and ring geometry ourselves (a GC-unloaded tile could not be re-uploaded: its bitmap is closed)
            clearBeforeRender: true,
            hello: false,
        });
    } catch (e) {
        canvas.remove();
        record('error', `WebGL init failed: ${describe(e)}`);
        const err = new Error('WEBGL_UNAVAILABLE');
        err.cause = e;
        throw err;
    }
    perf.mark('renderer-ready');
    return new PixiWorldRenderer(gl, canvas, (window.__exp && window.__exp.scale) ? { ...opts, fixedScale: window.__exp.scale } : opts);
}
