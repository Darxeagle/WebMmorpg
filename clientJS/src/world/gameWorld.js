// The world view of the game: entry `startWorld({ session, state, canvasHost, config, inputs })` -> `{ dispose(), pause(reason), resume(reason) }`.
//
// Creates the Pixi renderer inside `canvasHost`, loads the map the character stands on, follows the local player with the camera, and every
// animation frame turns the models into a draw list (drawListBuilder.js) and hands it to the renderer. Pointer / keyboard input on the canvas
// goes to the controllers (worldInput.js). Art (Warlord player set, NPC art) loads lazily after the first frame.
//
// The whole in-game interface is drawn INSIDE the canvas (D21; gui/gameGui.js builds it once the renderer exists and it is updated every frame
// right before the render): HUD, windows, chat, the stick and the on-screen keyboard. Nothing of the DOM overlaps the canvas while it animates.
// Anything DOM that has to appear over it PAUSES the world meanwhile: `pause(reason)` stops the frame loop and the renderer (the canvas keeps its
// last image), `resume(reason)` goes on; reasons are counted, the world runs again when none is left. The DOM debug panel is one such reason.
//
// `inputs` (all optional): `controllers` (createControllers() result: click, hotbar, stick, update(dtMs, nowMs), reset()), `hud` (app/hudProxy.js:
// the real HUD is attached to it; without one the HUD is just switched on), `perf`, `viewport` (ui/viewport.js createViewport() result: the world
// then uses the HUD's uiScale, frozen height included).
import { perf as globalPerf } from '../perf/perf.js';
import { MapModel } from '../model/mapModel.js';
import { Camera } from './camera.js';
import { detectMobile } from '../core/device.js';
import { ViewRegistry } from './views.js';
import { DrawListBuilder } from './drawListBuilder.js';
import { ArtStore } from './art.js';
import { SpriteSets } from './spriteSets.js';
import { TokenFrames } from './tokenFrames.js';
import { IconStore } from '../gui/render/iconStore.js';
import { pickEntity } from './picker.js';
import { WorldInputCore, bindWorldInput } from './worldInput.js';
import { resetDrawList } from '../render/drawlist.js';
import { record, describe, stamp, registerProbe, registerAction, onPanelState, isPanelOpen } from '../perf/errorLog.js';
import { readPixelProbe, classifySamples, formatSamples, addProbe, getPixelState, setSafeInfo, setRetry, autoOpen } from '../perf/pixelProbe.js';
import { resolveSafeGl, writeSafeGlFlag, storageOf } from '../perf/safeGl.js';

const MAX_DT_MS = 100;
/** The pixel probe (perf/pixelProbe.js) runs once this long after the world started, then at this interval. */
const PROBE_AFTER_MS = 3000;
const PROBE_EVERY_MS = 20000;
/** Debug action 'clear-canvas': '' (off), 'unsafe' (only while the renderer is not in safe GL), 'always'. Module state: survives the safe restart. */
let forceClear = '';
/** The debug panel's badge appears when no frame was drawn this long after the world started, or no map tile this long. */
const NO_FRAME_MS = 6000;
const NO_TILE_MS = 12000;
/** The player set loads after this many drawn frames (the first frame must not wait for it). */
const PLAYER_SET_AFTER_FRAMES = 2;

/** Phone layout (the camera's): a mobile device by core/device.js (or ?phone=1 / ?phone=0). */
export function detectPhone(win, query = {}) {
    return detectMobile(win, query);
}

/**
 * Starts the world. Second defence against a canvas that is "drawn" but stays empty on some phones: when the pixel probe (perf/pixelProbe.js)
 * finds the canvas blank while entities are in view, the world is torn down once and started again with the safe GL configuration
 * (perf/safeGl.js: preserveDrawingBuffer, no antialias, ladder from rung 1). If that start draws a visible world the choice is stored
 * (`webrpg.safeGl=1`), so the next start begins safe. The returned handle follows the restart (its fields read the current world).
 */
export async function startWorld(args) {
    const { canvasHost, config } = args;
    const win = canvasHost.ownerDocument.defaultView || window;
    const query = (config && config.query) || {};
    const storage = storageOf(win);
    const choice = resolveSafeGl(query, storage);
    setSafeInfo({ active: choice.safe, stored: choice.stored, source: choice.source });
    let current = null;
    let disposed = false;
    let retried = false;
    // Why the world is paused right now (the DOM debug panel, a DOM dialog of the app). A restarted renderer starts in the same state.
    const reasons = new Set();
    if (isPanelOpen()) reasons.add('debug');
    const apply = () => { if (current) current.setPaused(reasons.size > 0); };
    const offPanel = onPanelState((open) => {
        if (open) reasons.add('debug'); else reasons.delete('debug');
        apply();
    });

    const launch = async (safe, tag) => {
        const inner = await startWorldOnce(args, { safe, tag, onProbe, isPaused: () => reasons.size > 0 });
        if (disposed) inner.dispose(); else current = inner;
        return inner;
    };
    const restartSafe = async (before) => {
        setRetry({ at: Math.round(performance.now()), reason: `canvas empty (${before.reason || '?'}) at ${before.afterMs} ms: ${before.summary}`, before, after: null, persisted: false });
        record('warn', 'canvas looks empty: restarting the renderer once with the safe GL configuration');
        if (current) { const old = current; current = null; old.dispose(); }
        try {
            await launch(true, 'after-retry');
            setSafeInfo({ active: true, source: 'retry' });
        } catch (e) {
            record('error', `safe renderer restart failed: ${describe(e)}`);
        }
    };
    function onProbe(entry) {
        if (entry.verdict === 'empty' && !entry.safe && !retried && !disposed) {
            retried = true;
            win.setTimeout(() => { restartSafe(entry); }, 0); // leave the frame that found it
        } else if (entry.tag === 'after-retry') {
            const retry = getPixelState().retry;
            if (!retry) return;
            const ok = entry.verdict === 'ok';
            // Only a start that drew a visible world is remembered; an unresolved one stays a retry on the next start.
            setRetry({ ...retry, after: entry, persisted: ok && writeSafeGlFlag(storage, true) });
            if (ok) setSafeInfo({ stored: true });
            else record('error', `safe renderer retry did not help: probe ${entry.verdict}`);
        }
    }

    await launch(choice.safe, choice.safe ? 'safe-start' : 'first');
    return {
        get renderer() { return current ? current.renderer : null; },
        get camera() { return current ? current.camera : null; },
        get registry() { return current ? current.registry : null; },
        get builder() { return current ? current.builder : null; },
        get art() { return current ? current.art : null; },
        get sets() { return current ? current.sets : null; },
        get input() { return current ? current.input : null; },
        get gui() { return current ? current.gui : null; },
        get paused() { return reasons.size > 0; },
        pause(reason = 'app') {
            reasons.add(String(reason));
            apply();
        },
        resume(reason = 'app') {
            reasons.delete(String(reason));
            apply();
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            offPanel();
            if (current) current.dispose();
            current = null;
        },
    };
}

async function startWorldOnce({ session, state, canvasHost, config, inputs = {} }, mode) {
    const win = canvasHost.ownerDocument.defaultView || window;
    const doc = win.document;
    const query = (config && config.query) || {};
    const perf = inputs.perf || globalPerf;
    const origin = (config && config.staticBase) || '';
    const controllers = () => inputs.controllers || null;

    stamp('world-start');
    const [{ createWorldRenderer, createDrawList }, { createGameGui }] = await Promise.all([import('../render/index.js'), import('../gui/gameGui.js')]);
    const renderer = await createWorldRenderer({ parent: canvasHost, countDraws: perf.enabled, fixedScale: Number(query.scale) || 0, safe: mode.safe });
    const startedAt = performance.now();

    const camera = new Camera({ phone: detectPhone(win, query), width: renderer.width, height: renderer.height });
    const offResize = renderer.on('resize', (w, h) => camera.resize(w, h));
    const vp = inputs.viewport || null;
    let offViewport = () => {};
    if (vp) {
        camera.setUiScale(vp.current().scale);
        offViewport = vp.subscribe((v) => camera.setUiScale(v.scale));
    }

    const registry = new ViewRegistry(state);
    registry.bind();
    const frames = new TokenFrames(renderer);
    const icons = new IconStore({ renderer, origin });
    const art = new ArtStore({ renderer, origin });
    const sets = new SpriteSets(renderer, origin);
    const builder = new DrawListBuilder({
        state, registry, art, sets, frames, icons,
        aim: () => {
            const c = controllers();
            return c && c.hotbar && c.hotbar.isAiming() ? c.hotbar.preview : null;
        },
    });
    builder.bind();
    const dl = createDrawList();

    // ---- the in-canvas interface (HUD, windows, chat, stick, on-screen keyboard) ----
    const gg = createGameGui({
        renderer, host: canvasHost, viewport: vp, icons, session, state, controllers: inputs.controllers || null, hudProxy: inputs.hud || null, win, doc, query, perf,
        fpsExtras: () => {
            const r = registry;
            return { entDrawn: builder.stats.drawn, entTotal: r.npcs.length + r.players.length + r.items.length + r.nodes.length + r.shots.length };
        },
    });
    // The DOM measurement overlay (?perf=1) would sit above the animated canvas: the gui draws the same lines instead.
    perf.setOverlay(false);

    // ---- input ----
    const pickOut = { kind: '', id: null };
    const ground = { x: 0, y: 0 };
    const core = new WorldInputCore({
        controllers,
        controls: state.controls,
        camera,
        pick: (sx, sy) => {
            pickEntity(camera.view, registry.pickLists, sx, sy, pickOut);
            camera.view.toWorld(sx, sy, ground);
            return { hit: pickOut.kind ? { kind: pickOut.kind, id: pickOut.id } : null, ground: { x: ground.x, y: ground.y } };
        },
        groundAt: (sx, sy) => camera.view.toWorld(sx, sy, ground),
        releaseFocus: () => {
            gg.releaseFocus();
            const el = doc.activeElement;
            if (el && el !== doc.body && typeof el.blur === 'function') el.blur();
        },
    });
    // The gui stick feeds the same 'change' {active, dx, dy} contract the DOM stick had; a window / dialog open stops the keyboard walking.
    const input = bindWorldInput({ host: canvasHost, core, controllers, state, stick: gg.stick.events, blocked: gg.blocked, typing: gg.isTyping, win });

    // ---- map flow ----
    let mapToken = 0;
    let disposed = false;
    async function loadMap(mapId) {
        if (!mapId) return;
        const token = ++mapToken;
        camera.setUserZoom(camera.homeZoom);
        let kind = 'none';
        try {
            kind = await renderer.setMap(mapId, { origin, forceFlat: query.flat === '1' });
        } catch (e) {
            record('error', `map ${mapId} failed to open: ${describe(e)}`);
        }
        if (disposed || token !== mapToken) return;
        if (kind === 'none') {
            console.error(`[world] map ${mapId} could not be loaded`);
            return;
        }
        const manifest = renderer.mapSource && renderer.mapSource.manifest;
        const b = manifest && manifest.bounds ? manifest.bounds : null;
        const bounds = b ? { x: b.x, y: b.y, w: b.w, h: b.h } : null;
        const center = bounds ? { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 } : { x: 0, y: 0 };
        state.acceptMap(new MapModel({ mapId, name: mapId, center, bounds }));
        perf.mark('map-accepted');
    }
    const offs = [
        state.on('map_change_requested', (mapId) => { loadMap(mapId); }),
        session.on('characterSelected', (info) => { if (info && info.mapId && info.mapId !== state.currentMapId) loadMap(info.mapId); }),
    ];
    if (state.currentMapId) loadMap(state.currentMapId);

    // ---- frame loop ----
    // Every step of a frame is its own failure domain (input, controllers, camera, draw-list build, render): a throw is counted, reported to
    // the debug panel and the next step still runs, so one bad entity or controller can never leave the canvas showing a stale frame.
    let raf = 0;
    let last = 0;
    let drawnFrames = 0;
    let paused = false;
    const tmp = { x: 0, y: 0 };
    const loop = { ticks: 0, errors: 0, lastStage: '', lastError: '' };
    const fail = (stage, e) => {
        loop.errors++;
        loop.lastStage = stage;
        loop.lastError = describe(e);
        record('error', `frame ${stage}: ${loop.lastError}`);
        autoOpen('failed-frames');
    };
    // The pixel probe: runs right after a rendered frame (same task, before the browser clears the buffer).
    let nextProbeAt = startedAt + PROBE_AFTER_MS;
    let probes = 0;
    const runProbe = (t) => {
        nextProbeAt = t + PROBE_EVERY_MS;
        const entities = dl.bodies.length;
        const r = readPixelProbe(renderer.gl.gl);
        const cls = classifySamples(r.samples, { entities });
        const entry = {
            at: Math.round(t), afterMs: Math.round(t - startedAt), tag: probes++ === 0 ? mode.tag : 'periodic', safe: mode.safe,
            verdict: r.error ? 'unreadable' : cls.verdict, entities, w: r.w, h: r.h, samples: r.samples, summary: formatSamples(r.samples),
            transparent: cls.transparent, paper: cls.paper, reason: cls.reason, error: r.error || '', glError: r.glError || '',
        };
        addProbe(entry);
        if (entry.verdict === 'empty') {
            record('error', `world canvas looks empty (${cls.reason}): ${entities} entities in view, ${cls.transparent} transparent + ${cls.paper} paper-coloured of ${r.samples.length} pixels (${entry.summary})`);
            autoOpen('canvas-empty');
        } else if (entry.verdict === 'unreadable') {
            record('warn', `pixel probe could not read the canvas: ${entry.error || 'no samples'}`);
        }
        mode.onProbe(entry);
    };
    let failedOpened = false;
    // `?fps=N` caps the frame rate (the agent harness runs a software-rendered browser: 15 fps keeps its CPU use low); absent = every display frame.
    const frameGap = Number(query.fps) > 0 ? 1000 / Number(query.fps) - 2 : 0;
    const frame = (t) => {
        raf = 0;
        if (disposed || doc.hidden || paused) { last = 0; return; }
        raf = win.requestAnimationFrame(frame);
        if (frameGap && last && t - last < frameGap) return;
        loop.ticks++;
        const dtMs = last ? Math.min(t - last, MAX_DT_MS) : 1000 / 60;
        last = t;
        const dt = dtMs / 1000;
        let serverNow = 0;
        try { serverNow = session.clock.now(); } catch (e) { fail('clock', e); }

        try { input.poll(); } catch (e) { fail('input', e); }
        try {
            const c = controllers();
            if (c) c.update(dtMs, serverNow);
        } catch (e) {
            fail('controllers', e);
        }
        try {
            const me = state.selfPlayer;
            if (me) {
                me.positionAt(serverNow, tmp);
                if (Number.isFinite(tmp.x) && Number.isFinite(tmp.y)) camera.follow(tmp.x, tmp.y);
            }
            camera.update(dt);
            camera.writeTo(dl.camera);
        } catch (e) {
            fail('camera', e);
        }
        try {
            builder.build(dl, camera.view, serverNow, dt);
        } catch (e) {
            fail('build', e);
            resetDrawList(dl); // no entities this frame, but the map still draws
        }
        try { gg.update(dtMs); } catch (e) { fail('gui', e); }
        let drawn = false;
        try { drawn = renderer.render(dl); } catch (e) { fail('render', e); }
        if (renderer.framesFailed > 0 && !failedOpened) { failedOpened = true; autoOpen('failed-frames'); }
        if (drawn && forceClear && (forceClear === 'always' || !mode.safe)) {
            // The canvas has no alpha channel here (Pixi default), so "transparent" reads back as black; paper colour is the visible symptom.
            try { const g = renderer.gl.gl; g.clearColor(217 / 255, 183 / 255, 116 / 255, 1); g.clear(g.COLOR_BUFFER_BIT); } catch { /* test hook only */ }
        }
        if (drawn && t >= nextProbeAt) {
            try { runProbe(t); } catch (e) { nextProbeAt = t + PROBE_EVERY_MS; record('warn', `pixel probe failed: ${describe(e)}`); }
        }
        if (drawn && ++drawnFrames === PLAYER_SET_AFTER_FRAMES) {
            sets.loadPlayerSet().then((rt) => { if (rt) perf.mark('player-set'); }, (e) => record('error', `player set: ${describe(e)}`));
        }
    };

    // ---- debug panel hooks (perf/debugPanel.js reads the probe, the actions are test helpers) ----
    const offProbe = registerProbe('world', () => {
        const me = state.selfPlayer;
        const cam = camera.view;
        return {
            mapId: state.currentMapId,
            renderer: renderer.diagnostics(),
            stats: renderer.stats(),
            loop: { ticks: loop.ticks, drawn: drawnFrames, errors: loop.errors, lastStage: loop.lastStage, lastError: loop.lastError, hidden: doc.hidden },
            entities: {
                inModel: { npcs: registry.npcs.length, players: registry.players.length, items: registry.items.length, nodes: registry.nodes.length, shots: registry.shots.length },
                built: { ...builder.stats },
                lists: { markers: dl.markers.length, shadows: dl.shadows.length, bodies: dl.bodies.length, flashes: dl.flashes.length, plates: dl.plates.length },
            },
            camera: { x: cam.focusX, y: cam.focusY, zoom: cam.zoom, uiScale: cam.uiScale, s: cam.s, w: cam.width, h: cam.height, phone: camera.phone },
            self: me ? { x: me.pos.x, y: me.pos.y, moving: me.isMoving } : null,
            clockOffsetMs: session.clock.offset,
            pixel: getPixelState(),
        };
    });
    // Test hook `window.__debugClearCanvas('unsafe' | 'always' | 'off')`: wipes the canvas to the flat paper colour after every frame (the phone's symptom),
    // 'unsafe' only while the renderer is not in the safe GL configuration, so the retry has something to cure.
    const clearCanvas = (kind = 'unsafe') => { forceClear = kind === 'off' || kind === '' ? '' : kind === 'always' ? 'always' : 'unsafe'; return forceClear || 'off'; };
    win.__debugClearCanvas = clearCanvas;
    const offActions = [
        registerAction('clear-canvas', clearCanvas),
        registerAction('break-render', (stage = 'bodies') => { renderer.forceFail = stage; return renderer.forceFail; }),
        registerAction('break-builder', (on = true) => { builder.forceFail = Boolean(on); return builder.forceFail; }),
        registerAction('lose-context', () => renderer.debugLoseContext()),
    ];

    // ---- watchdog: say so when nothing reaches the screen ----
    const watchdog = [
        win.setTimeout(() => {
            if (drawnFrames === 0 && !disposed) {
                record('error', `no frame rendered ${NO_FRAME_MS / 1000} s after the world started (ticks ${loop.ticks}, errors ${loop.errors}, lost ${renderer.lost})`);
                autoOpen('no-frame');
            }
        }, NO_FRAME_MS),
        win.setTimeout(() => {
            if (disposed) return;
            const ms = renderer.mapSource;
            if (ms && ms.kind !== 'none' && ms.drawnCount === 0) {
                record('error', `no map tile drawn ${NO_TILE_MS / 1000} s after the world started (map ${ms.kind})`);
                autoOpen('no-tile');
            } else if (!ms && state.currentMapId) {
                record('error', `no map opened ${NO_TILE_MS / 1000} s after the world started`);
                autoOpen('no-tile');
            }
        }, NO_TILE_MS),
    ];
    stamp('world-ready');
    const start = () => { if (!raf && !disposed && !paused && !doc.hidden) raf = win.requestAnimationFrame(frame); };
    // Pause: the frame loop and the renderer stop (the canvas keeps its last image), every finger / key / text field is let go. Resume: carry on.
    const setPaused = (on) => {
        const v = Boolean(on);
        if (v === paused || disposed) return;
        paused = v;
        if (v) {
            if (raf) win.cancelAnimationFrame(raf);
            raf = 0;
            last = 0;
            renderer.setPaused(true);
            try { input.reset(); gg.gui.pointers.cancelAll(); gg.gui.focus.clear(); } catch (e) { record('warn', `pause: ${describe(e)}`); }
        } else {
            renderer.setPaused(false);
            last = 0;
            start();
        }
    };
    const onVisibility = () => {
        if (doc.hidden) {
            if (raf) win.cancelAnimationFrame(raf);
            raf = 0;
            last = 0;
        } else {
            start();
        }
    };
    doc.addEventListener('visibilitychange', onVisibility);
    offs.push(renderer.on('contextrestored', () => { last = 0; }));
    if (mode.isPaused && mode.isPaused()) { paused = true; renderer.setPaused(true); }
    start();

    return {
        renderer,
        camera,
        registry,
        builder,
        art,
        sets,
        input,
        gui: gg,
        setPaused,
        dispose() {
            if (disposed) return;
            disposed = true;
            if (raf) win.cancelAnimationFrame(raf);
            raf = 0;
            for (const id of watchdog) win.clearTimeout(id);
            if (win.__debugClearCanvas === clearCanvas) delete win.__debugClearCanvas;
            offProbe();
            for (const off of offActions) off();
            doc.removeEventListener('visibilitychange', onVisibility);
            for (const off of offs) off();
            offResize();
            offViewport();
            input.dispose();
            gg.dispose();
            perf.setOverlay(true);
            builder.dispose();
            icons.dispose();
            registry.dispose();
            renderer.dispose();
        },
    };
}
