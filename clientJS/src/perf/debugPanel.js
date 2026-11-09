// The debug panel: what a player can screenshot (or copy) when the game looks wrong and nobody can open devtools, e.g. inside Telegram on a phone.
// Loaded lazily by boot.js (never part of the first chunk). Dependency free; plain DOM with inline styles so it works even when the theme is broken.
//
// How it opens:
//   * a small red "!" badge (top left, above the HUD) appears as soon as any error was collected (perf/errorLog.js) or the world drew nothing
//     6 s after it started; tap it to open the panel. While the world runs the badge is a widget of the in-canvas gui (gui/hud/debugBadge.js)
//     and this DOM badge stays hidden: any DOM above an animated canvas hides the canvas in Telegram's Android WebView (D21)
//   * the panel is DOM, so while it is open the running world is PAUSED (errorLog setPanelOpen -> world/gameWorld.js) and resumes on Close
//   * it opens by itself (once per reason, world/gameWorld.js -> pixelProbe.autoOpen) when the watchdog fires (no frame / no tile), render frames
//     fail, or the pixel probe finds the canvas empty, so a screenshot of the phone carries the data
//   * 5 quick taps on the player's name in the status panel (ui/hud/playerStatus.js -> requestOpen) or `?debug=1`
// Inside: Copy (clipboard), Pause (stops the 1 s refresh so text can be selected), Close. `?perf=1` additionally keeps the green overlay.

import { getEntries, getErrorCount, getStamps, collectProbes, onError, actionNames, setPanelOpen, isGuiBadge, onGuiBadgeChange } from './errorLog.js';
import { perfLines } from './perf.js';
import { decodeStats } from '../core/decodeImage.js';

const BUILD = typeof __BUILD_ID__ !== 'undefined' ? __BUILD_ID__ : 'dev (unbuilt)';
const REFRESH_MS = 1000;
const Z = 100000;

// ---- snapshot ------------------------------------------------------------------------------------------------------------------------

function safe(fn, fallback = null) {
    try { return fn(); } catch { return fallback; }
}

/** Everything the report needs, as plain data (the page, Telegram, the probes registered by the game, the error log). */
/** What is painted at a few screen points: elementsFromPoint (top first) with tag, id/class, position, rect and background. */
function stackAt(win, doc) {
    const out = [];
    const w = win.innerWidth || 0;
    const h = win.innerHeight || 0;
    for (const [name, x, y] of [['top', w / 2, 10], ['mid', w / 2, h / 2], ['bottom', w / 2, h - 10]]) {
        const els = safe(() => doc.elementsFromPoint(x, y), []) || [];
        out.push({ name, x: Math.round(x), y: Math.round(y), els: els.slice(0, 7).map((el) => {
            const cs = safe(() => win.getComputedStyle(el));
            const r = safe(() => el.getBoundingClientRect());
            return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''} ${cs ? cs.position : ''} ${r ? `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}` : ''} bg=${cs ? cs.backgroundColor : ''} op=${cs ? cs.opacity : ''}`;
        }) });
    }
    // Computed paint-relevant styles of the canvas host and its canvas (the whole in-game interface is drawn inside it).
    for (const sel of ['#world', '#world canvas']) {
        const el = safe(() => doc.querySelector(sel));
        if (!el) { out.push({ name: sel, x: 0, y: 0, els: ['(none)'] }); continue; }
        const cs = safe(() => win.getComputedStyle(el));
        const r = safe(() => el.getBoundingClientRect());
        out.push({ name: sel, x: 0, y: 0, els: [`${r ? `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}` : ''} bg=${cs ? cs.backgroundColor : ''} img=${cs ? cs.backgroundImage.slice(0, 30) : ''} op=${cs ? cs.opacity : ''} blend=${cs ? cs.mixBlendMode : ''} filt=${cs ? cs.filter : ''} bf=${cs ? cs.backdropFilter : ''} wc=${cs ? cs.willChange : ''} ct=${cs ? cs.contain : ''} tr=${cs ? cs.transform.slice(0, 24) : ''} cs=${cs ? cs.colorScheme : ''}`] });
    }
    return out;
}

export function takeSnapshot(win = globalThis.window, doc = globalThis.document) {
    const nav = win.navigator || {};
    const vv = win.visualViewport;
    const wa = win.Telegram && win.Telegram.WebApp;
    const root = doc.documentElement;
    const cs = safe(() => win.getComputedStyle(root));
    const cssVar = (n) => (cs ? cs.getPropertyValue(n).trim() : '');
    return {
        build: BUILD,
        at: new Date().toISOString(),
        ua: nav.userAgent || '',
        dpr: win.devicePixelRatio,
        inner: [win.innerWidth, win.innerHeight],
        outer: [win.outerWidth, win.outerHeight],
        screen: win.screen ? [win.screen.width, win.screen.height] : null,
        root: [root.clientWidth, root.clientHeight],
        visual: vv ? { w: vv.width, h: vv.height, scale: vv.scale, top: vv.offsetTop, left: vv.offsetLeft } : null,
        safeArea: win.__tgSafeArea || null,
        cssVars: { uiScale: cssVar('--ui-scale'), uiW: cssVar('--ui-w'), uiH: cssVar('--ui-h'), tgTop: cssVar('--tg-safe-top'), tgRight: cssVar('--tg-safe-right'), tgBottom: cssVar('--tg-safe-bottom'), tgLeft: cssVar('--tg-safe-left') },
        tg: {
            seen: win.__tg ? { inTelegram: win.__tg.inTelegram, platform: win.__tg.platform, version: win.__tg.version } : null,
            webApp: wa ? { platform: wa.platform, version: wa.version, isFullscreen: wa.isFullscreen, isExpanded: wa.isExpanded, viewportHeight: wa.viewportHeight, viewportStableHeight: wa.viewportStableHeight } : null,
        },
        device: { memoryGB: nav.deviceMemory, cores: nav.hardwareConcurrency, touchPoints: nav.maxTouchPoints, pointerCoarse: safe(() => win.matchMedia('(pointer: coarse)').matches) },
        features: {
            OffscreenCanvas: typeof win.OffscreenCanvas !== 'undefined',
            createImageBitmap: typeof win.createImageBitmap === 'function',
            ResizeObserver: typeof win.ResizeObserver !== 'undefined',
            visualViewport: Boolean(vv),
            clipboard: Boolean(nav.clipboard && nav.clipboard.writeText),
        },
        stack: stackAt(win, doc),
        decode: { ...decodeStats },
        stamps: { ...getStamps() },
        probes: collectProbes(),
        actions: actionNames(),
        errorCount: getErrorCount(),
        entries: getEntries().map((e) => ({ ...e })),
    };
}

// ---- report ------------------------------------------------------------------------------------------------------------------------

const f1 = (n) => (typeof n === 'number' && Number.isFinite(n) ? String(Math.round(n * 10) / 10) : '-');
const dash = (v) => (v === undefined || v === null || v === '' ? '-' : String(v));
const wh = (a) => (Array.isArray(a) ? `${f1(a[0])}x${f1(a[1])}` : '-');
const yn = (b) => (b === undefined || b === null ? '-' : b ? 'yes' : 'no');

/** The WebGL context as the browser granted it (attributes, drawing buffer, lost flag). Pure. */
export function contextLines(cx) {
    if (!cx) return [];
    if (cx.error) return [`gl context ERROR ${cx.error}`];
    const a = cx.attributes || {};
    const b = cx.drawingBuffer || {};
    return [
        `gl attrs: alpha ${yn(a.alpha)} antialias ${yn(a.antialias)} preserveDrawingBuffer ${yn(a.preserveDrawingBuffer)} premultipliedAlpha ${yn(a.premultipliedAlpha)} depth ${yn(a.depth)} stencil ${yn(a.stencil)} power ${dash(a.powerPreference)}`,
        `drawing buffer ${dash(b.w)}x${dash(b.h)}   gl.isContextLost() ${yn(cx.lost)}   safe GL config ${yn(cx.safe)}`,
    ];
}

/** The pixel probe, the safe-GL switch and the automatic retry (perf/pixelProbe.js getPixelState). Pure. */
export function pixelLines(px) {
    if (!px) return [];
    const L = [];
    const s = px.safe || {};
    L.push(`pixel probe (9 points, RGBA; paper 217,183,116): safe GL active ${yn(s.active)}  source ${dash(s.source)}  stored flag webrpg.safeGl ${yn(s.stored)}`);
    const probes = px.probes || [];
    if (probes.length === 0) L.push('  no probe yet (first one 3 s after the world started)');
    probes.forEach((p, i) => {
        const verdict = p.verdict === 'empty' ? `EMPTY (${dash(p.reason)})` : p.verdict;
        L.push(`  #${i + 1} ${dash(p.tag)} @${f1((p.afterMs || 0) / 1000)}s ${verdict}  entities ${dash(p.entities)}  buffer ${dash(p.w)}x${dash(p.h)}  transparent ${dash(p.transparent)} paper ${dash(p.paper)}${p.error ? `  error ${p.error}` : ''}${p.glError ? `  glError ${p.glError}` : ''}`);
        if (i === 0 || i === probes.length - 1) L.push(`     ${p.summary || '-'}`);
    });
    const r = px.retry;
    if (r) {
        L.push(`retry with safe GL: done @${f1((r.at || 0) / 1000)}s  reason ${dash(r.reason)}`);
        L.push(`  after the retry: ${r.after ? `${r.after.verdict === 'empty' ? 'EMPTY' : r.after.verdict} (${dash(r.after.summary)})` : 'no probe yet'}   stored for next start ${yn(r.persisted)}`);
    } else {
        L.push('retry with safe GL: none');
    }
    return L;
}

/** The report as lines of text (a monospace, wrapping view and the clipboard text). Pure: takes the snapshot. */
export function buildReport(snap) {
    const L = [];
    const w = snap.probes && snap.probes.world && !snap.probes.world.error ? snap.probes.world : null;
    const r = w ? w.renderer : null;
    L.push(`WebRpg debug   build ${snap.build}`);
    L.push(`at ${snap.at}   errors ${snap.errorCount}`);
    L.push(`UA ${snap.ua}`);
    L.push('-- screen --');
    L.push(`dpr ${f1(snap.dpr)}   inner ${wh(snap.inner)}   visualViewport ${snap.visual ? `${f1(snap.visual.w)}x${f1(snap.visual.h)} @${f1(snap.visual.scale)} off ${f1(snap.visual.left)},${f1(snap.visual.top)}` : 'none'}`);
    L.push(`outer ${wh(snap.outer)}   screen ${wh(snap.screen)}   html ${wh(snap.root)}`);
    const sa = snap.safeArea;
    L.push(`safe area (__tgSafeArea) ${sa ? `t${sa.top} r${sa.right} b${sa.bottom} l${sa.left}` : 'not set'}   css ${snap.cssVars.tgTop || '-'}/${snap.cssVars.tgRight || '-'}/${snap.cssVars.tgBottom || '-'}/${snap.cssVars.tgLeft || '-'}`);
    L.push(`ui scale ${dash(snap.cssVars.uiScale)}   hud ${dash(snap.cssVars.uiW)} x ${dash(snap.cssVars.uiH)}`);
    const tg = snap.tg;
    L.push(`telegram ${tg.seen ? `in=${yn(tg.seen.inTelegram)} platform=${dash(tg.seen.platform)} v${dash(tg.seen.version)}` : 'shell not started'}${tg.webApp ? `   fullscreen=${yn(tg.webApp.isFullscreen)} expanded=${yn(tg.webApp.isExpanded)} vh=${dash(tg.webApp.viewportHeight)}/${dash(tg.webApp.viewportStableHeight)}` : ''}`);
    L.push(`device mem ${dash(snap.device.memoryGB)} GB  cores ${dash(snap.device.cores)}  touch ${dash(snap.device.touchPoints)}  coarse ${yn(snap.device.pointerCoarse)}`);
    L.push(`has: OffscreenCanvas ${yn(snap.features.OffscreenCanvas)}  createImageBitmap ${yn(snap.features.createImageBitmap)}  ResizeObserver ${yn(snap.features.ResizeObserver)}  clipboard ${yn(snap.features.clipboard)}`);

    L.push('-- element stack (top first) --');
    for (const s of snap.stack || []) {
        L.push(`${s.name} (${s.x},${s.y}):`);
        for (const e of s.els) L.push('  ' + e);
    }
    L.push('-- renderer --');
    if (!snap.probes || !snap.probes.world) {
        L.push('world not started (no renderer yet)');
    } else if (!w) {
        L.push(`world probe failed: ${snap.probes.world.error}`);
    } else if (r) {
        const gl = r.gl || {};
        const cv = r.canvas || {};
        const sc = r.scale || {};
        L.push(`type ${dash(gl.type)}   context lost ${yn(r.contextLost)} (flag ${yn(r.lostFlag)})   losses ${r.contextLosses} / restores ${r.contextRestores}`);
        L.push(`gpu ${dash(gl.vendor)} | ${dash(gl.renderer)}`);
        L.push(`gl ${dash(gl.glVersion)}   max texture ${dash(gl.maxTextureSize)}   units ${dash(gl.maxTextureUnits)}${gl.error ? `   ERROR ${gl.error}` : ''}`);
        const rc = cv.cssRect;
        L.push(`canvas css ${rc ? `${f1(rc.w)}x${f1(rc.h)} @${f1(rc.x)},${f1(rc.y)}` : '-'}   backing ${cv.backing ? `${cv.backing.w}x${cv.backing.h}` : '-'}   style ${dash(cv.styleSize)}`);
        L.push(`parent ${cv.parent ? `${cv.parent.w}x${cv.parent.h}` : '-'}   renderer size ${cv.renderer ? `${cv.renderer.w}x${cv.renderer.h}` : '-'}`);
        L.push(`dpr ladder [${(sc.ladder || []).map((v) => Math.round(v * 100) / 100).join(', ')}] rung ${sc.rung}${sc.minRung ? ` (floor ${sc.minRung})` : ''}   resolution ${f1(sc.resolution)} (dpr ${f1(sc.dpr)}, cap ${sc.maxDpr}${sc.fixed ? `, fixed ${sc.fixed}` : ''})   frame interval ${f1(sc.frameIntervalMs)} ms`);
        for (const line of contextLines(r.context)) L.push(line);
        for (const line of pixelLines(w.pixel)) L.push(line);
        const m = r.map || {};
        L.push(`-- map ${dash(w.mapId)} --`);
        L.push(`kind ${dash(m.kind)} (source ${dash(m.sourceKind)})`);
        const t = m.tiles;
        if (t) {
            L.push(`tiles requested ${t.requested}  decoded ${t.decoded}  uploaded ${t.uploaded}  FAILED ${t.failed}  upload-failed ${t.uploadFailed}  timed-out ${t.timedOut}`);
            L.push(`in flight ${t.inFlight}  queued ${t.queued}  resident ${t.resident}  drawn ${t.drawn}  lod ${t.lod}`);
            L.push(`last tile error: ${dash(t.lastError)}`);
        } else {
            L.push('no map source / no tiles requested yet');
        }
        const u = m.upload || {};
        L.push(`gl upload bitmap ${dash(u.bitmap)}  canvas ${dash(u.canvas)}  gl errors ${dash(u.glErrors)}  retried via canvas ${dash(u.retriedViaCanvas)}  last: ${dash(u.lastGlError)}`);
        const d = snap.decode;
        L.push(`decode bitmap ${d.bitmap}  <img> fallback ${d.fallback}  failed ${d.failed}  last: ${dash(d.lastError)}`);
        L.push('-- entities / frames --');
        const e = w.entities || {};
        const im = e.inModel || {};
        const b = e.built || {};
        const ls = e.lists || {};
        L.push(`in model: npcs ${im.npcs} players ${im.players} items ${im.items} nodes ${im.nodes} shots ${im.shots}  (total ${(im.npcs | 0) + (im.players | 0) + (im.items | 0) + (im.nodes | 0) + (im.shots | 0)})`);
        L.push(`drawn: candidates ${b.candidates} views ${b.drawn} plates ${b.plates}   draw list markers ${ls.markers} shadows ${ls.shadows} bodies ${ls.bodies} flashes ${ls.flashes} plates ${ls.plates}`);
        L.push(`builder failures ${dash(b.failures)}   last: ${dash(b.lastError)}`);
        const c = w.camera || {};
        L.push(`camera focus ${f1(c.x)},${f1(c.y)}  zoom ${f1(c.zoom)}  ui ${f1(c.uiScale)}  s ${f1(c.s)}  view ${f1(c.w)}x${f1(c.h)}  phone ${yn(c.phone)}`);
        L.push(`self ${w.self ? `${f1(w.self.x)},${f1(w.self.y)} moving ${yn(w.self.moving)}` : 'none'}   clock offset ${f1(w.clockOffsetMs)} ms`);
        const lp = w.loop || {};
        const dr = r.draw || {};
        L.push(`loop ticks ${lp.ticks}  frames drawn ${dr.framesDrawn}  frames with failures ${dr.framesFailed}  loop errors ${lp.errors}${lp.hidden ? '  (page hidden)' : ''}`);
        L.push(`last loop error: ${lp.lastError ? `${lp.lastStage}: ${lp.lastError}` : '-'}`);
        L.push(`last render error: ${dr.lastError ? `${dr.lastStage}: ${dr.lastError}` : '-'}   total ${dr.errors}   by pass ${JSON.stringify(dr.byStage || {})}${dr.forceFail ? `   FORCED ${dr.forceFail}` : ''}`);
        L.push(`draw calls ${dash(dr.draws)}   atlas pages ${dash(r.registry && r.registry.atlasPages)}   textures ${dash(r.registry && r.registry.textureMiB)} MiB`);
    }

    L.push('-- perf --');
    for (const line of perfLines(w ? w.stats : null, {})) if (line) L.push(line);
    const st = snap.stamps || {};
    const names = Object.keys(st).sort((a, b) => st[a] - st[b]);
    L.push(`-- moments (ms since page start) --`);
    L.push(names.length ? names.map((n) => `${n} ${st[n]}`).join('   ') : '-');

    L.push(`-- last messages (${snap.entries.length}, newest last; xN = repeats) --`);
    if (snap.entries.length === 0) L.push('none');
    for (const e of snap.entries) L.push(`${e.level === 'error' ? 'E' : 'w'}${e.count > 1 ? ` x${e.count}` : ''} @${e.last} ${e.text}`);
    return L;
}

// ---- DOM ---------------------------------------------------------------------------------------------------------------------------

const BTN = 'font:600 13px/1 monospace;min-height:36px;min-width:64px;padding:0 12px;margin-left:6px;color:#f0e9d5;background:#2b2618;border:1px solid #8a7541;border-radius:4px;touch-action:manipulation';

/** Copies `text` to the clipboard; resolves true on success. Tries the async API, then a hidden textarea + execCommand. */
export async function copyToClipboard(text, win = globalThis.window, doc = globalThis.document) {
    try {
        if (win.navigator.clipboard && win.navigator.clipboard.writeText) {
            await win.navigator.clipboard.writeText(text);
            return true;
        }
    } catch { /* blocked: try the old way */ }
    try {
        const ta = doc.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0';
        doc.body.appendChild(ta);
        ta.select();
        const ok = doc.execCommand('copy');
        ta.remove();
        return Boolean(ok);
    } catch {
        return false;
    }
}

/**
 * Builds the panel (hidden) and its badge (hidden) on document.body. Returns { open, close, toggle, showBadge, isOpen, refresh, el }.
 * `snapshot` is injectable for tests.
 */
export function createDebugPanel({ win = globalThis.window, doc = globalThis.document, snapshot = () => takeSnapshot(win, doc) } = {}) {
    const stop = (e) => e.stopPropagation(); // nothing under the panel / badge should see these presses

    const badge = doc.createElement('button');
    badge.type = 'button';
    badge.setAttribute('aria-label', 'Open the debug panel');
    badge.style.cssText = `position:fixed;left:calc(var(--safe-left,0px) + 4px);top:calc(var(--safe-top,0px) + 4px);z-index:${Z};display:none;min-width:34px;height:34px;padding:0 8px;`
        + 'font:700 15px/1 monospace;color:#fff;background:#c62828;border:2px solid #fff;border-radius:17px;box-shadow:0 1px 4px rgba(0,0,0,.6);touch-action:manipulation;pointer-events:auto';
    badge.textContent = '!';

    const root = doc.createElement('div');
    root.style.cssText = `position:fixed;left:0;right:0;top:0;max-height:62%;z-index:${Z + 1};display:none;flex-direction:column;box-sizing:border-box;`
        + 'padding:calc(var(--safe-top,0px) + 4px) calc(var(--safe-right,0px) + 6px) 6px calc(var(--safe-left,0px) + 6px);background:rgba(14,12,9,.94);color:#e8e2d0;border-bottom:2px solid #c62828;pointer-events:auto';
    const bar = doc.createElement('div');
    bar.style.cssText = 'display:flex;align-items:center;justify-content:flex-end;flex:0 0 auto;padding-bottom:4px';
    const title = doc.createElement('span');
    title.style.cssText = 'flex:1 1 auto;font:700 13px/1.2 monospace;color:#ffe066';
    title.textContent = 'debug';
    const mk = (label, fn) => {
        const b = doc.createElement('button');
        b.type = 'button';
        b.style.cssText = BTN;
        b.textContent = label;
        b.addEventListener('click', fn);
        return b;
    };
    const body = doc.createElement('pre');
    body.style.cssText = 'flex:1 1 auto;min-height:0;margin:0;overflow:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;touch-action:pan-y;'
        + 'font:12px/1.4 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;user-select:text;-webkit-user-select:text';
    let open = false;
    let paused = false;
    let timer = null;
    let lastText = '';

    const copyBtn = mk('Copy', async () => {
        const ok = await copyToClipboard(lastText || buildReport(snapshot()).join('\n'), win, doc);
        copyBtn.textContent = ok ? 'Copied' : 'Select';
        if (!ok) { // no clipboard at all: leave the text selected for a manual copy
            paused = true;
            pauseBtn.textContent = 'Resume';
            try { const rg = doc.createRange(); rg.selectNodeContents(body); const sel = win.getSelection(); sel.removeAllRanges(); sel.addRange(rg); } catch { /* ignore */ }
        }
        win.setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
    });
    const pauseBtn = mk('Pause', () => {
        paused = !paused;
        pauseBtn.textContent = paused ? 'Resume' : 'Pause';
        if (!paused) refresh();
    });
    const closeBtn = mk('Close', () => api.close());
    bar.append(title, copyBtn, pauseBtn, closeBtn);
    root.append(bar, body);
    for (const el of [badge, root]) {
        for (const ev of ['pointerdown', 'pointerup', 'touchstart', 'touchmove', 'mousedown', 'wheel']) el.addEventListener(ev, stop);
    }
    badge.addEventListener('click', () => api.open());

    function refresh() {
        if (!open) return;
        let lines;
        try {
            lines = buildReport(snapshot());
        } catch (e) {
            lines = [`debug report failed: ${e && e.message ? e.message : e}`];
        }
        lastText = lines.join('\n');
        const keep = body.scrollTop;
        body.textContent = lastText;
        body.scrollTop = keep;
        title.textContent = `debug  errors ${getErrorCount()}`;
    }

    const api = {
        el: root,
        badge,
        isOpen: () => open,
        refresh,
        showBadge() {
            if (isGuiBadge()) { // the running world draws its own badge
                badge.style.display = 'none';
                return;
            }
            if (!badge.isConnected) doc.body.appendChild(badge);
            badge.style.display = 'inline-block';
            const text = getErrorCount() > 0 ? `!${getErrorCount() > 99 ? '99+' : getErrorCount()}` : 'i';
            if (badge.textContent !== text) badge.textContent = text;
        },
        open() {
            if (!root.isConnected) doc.body.appendChild(root);
            open = true;
            paused = false;
            pauseBtn.textContent = 'Pause';
            root.style.display = 'flex';
            badge.style.display = 'none';
            setPanelOpen(true);
            refresh();
            if (!timer) timer = win.setInterval(() => { if (!paused) refresh(); }, REFRESH_MS);
        },
        close() {
            open = false;
            root.style.display = 'none';
            if (timer) { win.clearInterval(timer); timer = null; }
            setPanelOpen(false);
            if (getErrorCount() > 0) api.showBadge();
        },
        toggle() { if (open) api.close(); else api.open(); },
    };
    onError(() => { if (!open) api.showBadge(); }); // an open panel refreshes itself every second
    // The world stopped drawing its own badge (left the game): the DOM one takes over when there is something to report.
    onGuiBadgeChange((on) => {
        if (on) badge.style.display = 'none';
        else if (!open && getErrorCount() > 0) api.showBadge();
    });
    return api;
}

let singleton = null;

/** The one panel of the page (created on first use). boot.js calls this after importing the module. */
export function ensurePanel() {
    if (!singleton) singleton = createDebugPanel();
    return singleton;
}
