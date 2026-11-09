import { describe, it, expect, beforeEach } from 'vitest';
import { buildReport, copyToClipboard, createDebugPanel } from '../../src/perf/debugPanel.js';
import { createTapCounter } from '../../src/perf/tapCounter.js';
import { record, resetForTests, setGuiBadge, isPanelOpen } from '../../src/perf/errorLog.js';
import { makeFakeDocument } from '../ui/fakeDom.js';

function snap(over = {}) {
    return {
        build: 'abc1234 2026-10-24T10:00:00Z',
        at: '2026-10-24T10:00:01.000Z',
        ua: 'Mozilla/5.0 (Linux; Android 14) Telegram-Android/11.0',
        dpr: 2.6,
        inner: [411, 912],
        outer: [411, 912],
        screen: [411, 914],
        root: [411, 912],
        visual: { w: 411, h: 912, scale: 1, top: 0, left: 0 },
        safeArea: { top: 48, right: 0, bottom: 24, left: 0 },
        cssVars: { uiScale: '0.7339', uiW: '560px', uiH: '1242px', tgTop: '48px', tgRight: '0px', tgBottom: '24px', tgLeft: '0px' },
        tg: { seen: { inTelegram: true, platform: 'android', version: '8.0' }, webApp: { platform: 'android', version: '8.0', isFullscreen: true, isExpanded: true, viewportHeight: 912, viewportStableHeight: 912 } },
        device: { memoryGB: 4, cores: 8, touchPoints: 5, pointerCoarse: true },
        features: { OffscreenCanvas: true, createImageBitmap: true, ResizeObserver: true, visualViewport: true, clipboard: true },
        decode: { bitmap: 12, fallback: 3, failed: 0, lastError: 'createImageBitmap failed (x); used <img>' },
        stamps: { boot: 20, 'first-draw': 3100, 'world-start': 900 },
        probes: {},
        actions: [],
        errorCount: 1,
        entries: [{ level: 'error', text: 'render bodies: TypeError: x', count: 4, first: 1, last: 99 }, { level: 'warn', text: 'careful', count: 1, first: 2, last: 2 }],
        ...over,
    };
}

const worldProbe = {
    mapId: 'hearthfield',
    renderer: {
        gl: { type: 'webgl2', vendor: 'Qualcomm', renderer: 'Adreno (TM) 730', glVersion: 'WebGL 2.0', maxTextureSize: 4096, maxTextureUnits: 16 },
        contextLost: false, lostFlag: false, contextLosses: 0, contextRestores: 0,
        canvas: { cssRect: { x: 0, y: 0, w: 411, h: 912 }, styleSize: '100% x 100%', backing: { w: 822, h: 1824 }, parent: { w: 411, h: 912 }, renderer: { w: 411, h: 912 } },
        scale: { resolution: 2, dpr: 2, maxDpr: 2, fixed: 0, ladder: [2, 1.5, 1.25, 1, 0.8], rung: 0, frameIntervalMs: 16.7 },
        map: { kind: 'bake', sourceKind: 'bake', tiles: { requested: 20, decoded: 19, uploaded: 18, failed: 2, uploadFailed: 1, timedOut: 0, cancelled: 0, inFlight: 1, queued: 0, resident: 18, drawn: 18, lod: 0, lastError: 'lod0 t_1_2: HTTP 404' }, upload: { bitmap: 17, canvas: 1, glErrors: 1, retriedViaCanvas: 1, lastGlError: 'INVALID_OPERATION on bitmap upload' } },
        draw: { framesDrawn: 598, framesFailed: 4, errors: 4, byStage: { bodies: 4 }, lastError: 'TypeError: x', lastStage: 'bodies', forceFail: '', draws: 12 },
        registry: { atlasPages: 1, textureMiB: 4.2 },
    },
    stats: { fps: 60, frameAvg: 16.7, frameP95: 18, cpuAvg: 2, scale: 2, dpr: 2, textureMiB: 20, tileMiB: 16, tilesResident: 18, tilesDrawn: 18, lod: 0, drawCalls: 12, heapMiB: 30, mapKind: 'bake', contextLosses: 0 },
    loop: { ticks: 600, drawn: 598, errors: 0, lastStage: '', lastError: '', hidden: false },
    entities: { inModel: { npcs: 3, players: 2, items: 1, nodes: 5, shots: 0 }, built: { candidates: 9, drawn: 9, plates: 14, failures: 0, lastError: '' }, lists: { markers: 1, shadows: 9, bodies: 9, flashes: 0, plates: 14 } },
    camera: { x: 92, y: -975, zoom: 0.7, uiScale: 0.73, s: 0.51, w: 411, h: 912, phone: true },
    self: { x: 92, y: -975, moving: false },
    clockOffsetMs: -120,
};

describe('buildReport', () => {
    it('shows the page, Telegram, canvas, GPU, ladder, tiles, entities, frames and the last messages', () => {
        const text = buildReport(snap({ probes: { world: worldProbe } })).join('\n');
        for (const needle of [
            'build abc1234', 'dpr 2.6', 'inner 411x912', 'visualViewport 411x912', 't48 r0 b24 l0', 'platform=android v8.0', 'fullscreen=yes',
            'type webgl2', 'Qualcomm | Adreno (TM) 730', 'max texture 4096', 'canvas css 411x912', 'backing 822x1824', 'parent 411x912',
            'ladder [2, 1.5, 1.25, 1, 0.8] rung 0', 'resolution 2', 'map hearthfield', 'kind bake',
            'requested 20  decoded 19  uploaded 18  FAILED 2  upload-failed 1', 'last tile error: lod0 t_1_2: HTTP 404',
            'bitmap 12  <img> fallback 3', 'npcs 3 players 2 items 1 nodes 5 shots 0  (total 11)', 'views 9 plates 14', 'frames drawn 598  frames with failures 4',
            'last render error: bodies: TypeError: x', '{"bodies":4}', 'first-draw 3100', 'E x4 @99 render bodies: TypeError: x', 'w @2 careful',
        ]) expect(text).toContain(needle);
        // moments are sorted by time
        expect(text.indexOf('boot 20')).toBeLessThan(text.indexOf('world-start 900'));
        expect(text.indexOf('world-start 900')).toBeLessThan(text.indexOf('first-draw 3100'));
    });

    it('says so when the world has not started or its probe failed', () => {
        expect(buildReport(snap()).join('\n')).toContain('world not started');
        expect(buildReport(snap({ probes: { world: { error: 'boom' } } })).join('\n')).toContain('world probe failed: boom');
    });

    it('survives a bare snapshot (missing optional parts print dashes)', () => {
        const lines = buildReport(snap({ visual: null, safeArea: null, tg: { seen: null, webApp: null }, entries: [], stamps: {} }));
        const text = lines.join('\n');
        expect(text).toContain('visualViewport none');
        expect(text).toContain('safe area (__tgSafeArea) not set');
        expect(text).toContain('shell not started');
        expect(text).toContain('none');
    });
});

describe('tap counter', () => {
    it('fires on the fifth quick tap, not when the taps are slow', () => {
        let t = 0;
        const c = createTapCounter({ count: 5, gapMs: 800, now: () => t });
        const fired = [];
        for (let i = 0; i < 5; i++) { t += 300; fired.push(c.tap()); }
        expect(fired).toEqual([false, false, false, false, true]);
        fired.length = 0;
        for (let i = 0; i < 5; i++) { t += 900; fired.push(c.tap()); }
        expect(fired.every((f) => f === false)).toBe(true);
        // a gap in the middle restarts the run
        const d = createTapCounter({ count: 3, gapMs: 500, now: () => t });
        t += 100; d.tap(); t += 100; d.tap(); t += 600; expect(d.tap()).toBe(false);
        t += 100; d.tap(); t += 100; expect(d.tap()).toBe(true);
    });
});

describe('copyToClipboard', () => {
    it('uses the async clipboard API when there is one', async () => {
        let got = '';
        const win = { navigator: { clipboard: { writeText: async (t) => { got = t; } } } };
        expect(await copyToClipboard('hello', win, makeFakeDocument())).toBe(true);
        expect(got).toBe('hello');
    });

    it('falls back to a textarea + execCommand, and reports failure honestly', async () => {
        const doc = makeFakeDocument();
        doc.execCommand = () => true;
        const ta = [];
        const create = doc.createElement;
        doc.createElement = (tag) => { const n = create(tag); n.select = () => {}; ta.push(n); return n; };
        const win = { navigator: { clipboard: { writeText: async () => { throw new Error('denied'); } } } };
        expect(await copyToClipboard('x', win, doc)).toBe(true);
        expect(ta[0].value).toBe('x');
        doc.execCommand = () => false;
        expect(await copyToClipboard('x', win, doc)).toBe(false);
    });
});

describe('createDebugPanel', () => {
    beforeEach(() => resetForTests());

    function setup() {
        const doc = makeFakeDocument();
        const intervals = [];
        const win = { setInterval: (fn) => { intervals.push(fn); return intervals.length; }, clearInterval() {}, setTimeout: () => 0 };
        const panel = createDebugPanel({ win, doc, snapshot: () => snap() });
        return { doc, win, panel, intervals };
    }

    it('stays invisible until asked; the badge shows the error count, the panel shows the report', () => {
        const { panel } = setup();
        expect(panel.isOpen()).toBe(false);
        record('error', 'first problem');
        record('error', 'second problem');
        expect(panel.badge.style.display).toBe('inline-block'); // its own onError listener
        expect(panel.badge.textContent).toBe('!2');
        panel.open();
        expect(panel.isOpen()).toBe(true);
        expect(panel.el.style.display).toBe('flex');
        expect(panel.badge.style.display).toBe('none');
        expect(panel.el.textContent).toContain('WebRpg debug');
        expect(panel.el.textContent).toContain('abc1234');
        panel.close();
        expect(panel.el.style.display).toBe('none');
        expect(panel.badge.style.display).toBe('inline-block'); // errors exist: the badge returns
    });

    it('opens by toggle and never lets a pointer press through to the page', () => {
        const { panel } = setup();
        panel.toggle();
        expect(panel.isOpen()).toBe(true);
        let reached = false;
        const ev = panel.el.dispatch('pointerdown', { stopPropagation() { reached = true; } });
        expect(reached).toBe(true);
        expect(ev.type).toBe('pointerdown');
        panel.toggle();
        expect(panel.isOpen()).toBe(false);
    });

    it('while the world draws the badge itself (gui) the DOM badge stays hidden, and it comes back when the gui lets go', () => {
        const { panel } = setup();
        setGuiBadge(true);
        record('error', 'boom');
        expect(panel.badge.style.display).not.toBe('inline-block');
        setGuiBadge(false);
        expect(panel.badge.style.display).toBe('inline-block');
        expect(panel.badge.textContent).toBe('!1');
    });

    it('opening and closing tells the world (it pauses while the DOM panel is up)', () => {
        const { panel } = setup();
        expect(isPanelOpen()).toBe(false);
        panel.open();
        expect(isPanelOpen()).toBe(true);
        panel.close();
        expect(isPanelOpen()).toBe(false);
    });
});
