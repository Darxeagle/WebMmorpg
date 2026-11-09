import { describe, it, expect, beforeEach, vi } from 'vitest';
import { gridPoints, classifySamples, formatSamples, readPixelProbe, addProbe, getPixelState, setRetry, resetPixelState, autoOpen, PAPER } from '../../src/perf/pixelProbe.js';
import { formatCounter, counterWanted, createFpsCounter } from '../../src/perf/fpsCounter.js';
import { resolveSafeGl, readSafeGlFlag, writeSafeGlFlag, SAFE_GL_KEY } from '../../src/perf/safeGl.js';
import { contextLines, pixelLines } from '../../src/perf/debugPanel.js';
import { onOpenRequest, resetForTests } from '../../src/perf/errorLog.js';
import { ScaleController } from '../../src/render/scale.js';
import { makeFakeDocument } from '../ui/fakeDom.js';

const px = (r, g, b, a) => ({ x: 0, y: 0, r, g, b, a });
const nine = (s) => Array.from({ length: 9 }, () => ({ ...s }));

describe('gridPoints', () => {
    it('gives nine points, row by row, inside the canvas', () => {
        const pts = gridPoints(900, 1800);
        expect(pts).toHaveLength(9);
        expect(pts[0]).toEqual({ x: 150, y: 300 });
        expect(pts[4]).toEqual({ x: 450, y: 900 });
        expect(pts[8]).toEqual({ x: 750, y: 1500 });
    });
    it('stays inside a tiny canvas', () => {
        for (const p of gridPoints(1, 1)) expect(p).toEqual({ x: 0, y: 0 });
    });
});

describe('classifySamples', () => {
    it('is ok when any pixel carries a picture', () => {
        const s = nine(px(217, 183, 116, 255));
        s[4] = px(40, 90, 30, 255);
        expect(classifySamples(s, { entities: 5 }).verdict).toBe('ok');
    });
    it('is empty when everything is transparent while entities are in view', () => {
        const r = classifySamples(nine(px(0, 0, 0, 0)), { entities: 3 });
        expect(r).toEqual({ verdict: 'empty', transparent: 9, paper: 0, reason: 'blank' });
    });
    it('is empty when everything is the paper colour (within 3), or a mix of paper and transparent', () => {
        expect(classifySamples(nine(px(...PAPER, 255)), { entities: 1 }).verdict).toBe('empty');
        expect(classifySamples(nine(px(216, 185, 118, 255)), { entities: 1 }).verdict).toBe('empty');
        const mix = nine(px(0, 0, 0, 0));
        mix[3] = px(...PAPER, 255);
        expect(classifySamples(mix, { entities: 1 })).toMatchObject({ verdict: 'empty', transparent: 8, paper: 1 });
    });
    it('proves nothing without entities in view, nor without samples', () => {
        expect(classifySamples(nine(px(0, 0, 0, 0)), { entities: 0 }).verdict).toBe('no-entities');
        expect(classifySamples([], { entities: 4 }).verdict).toBe('unreadable');
    });
    it('calls one flat colour empty too (a bare clear colour), but not a picture that varies', () => {
        expect(classifySamples(nine(px(169, 146, 94, 255)), { entities: 2 })).toMatchObject({ verdict: 'empty', reason: 'flat' });
        expect(classifySamples(nine(px(169, 146, 94, 255)), { entities: 0 }).verdict).toBe('no-entities');
        const varied = nine(px(169, 146, 94, 255));
        varied[2] = px(150, 130, 80, 255);
        expect(classifySamples(varied, { entities: 2 }).verdict).toBe('ok');
    });
    it('names the reason of a blank canvas', () => {
        expect(classifySamples(nine(px(0, 0, 0, 0)), { entities: 3 }).reason).toBe('blank');
    });
});

describe('formatSamples', () => {
    it('prints x,y=r,g,b,a', () => {
        expect(formatSamples([{ x: 1, y: 2, r: 3, g: 4, b: 5, a: 6 }, { x: 7, y: 8, r: 9, g: 10, b: 11, a: 12 }])).toBe('1,2=3,4,5,6 7,8=9,10,11,12');
    });
});

function fakeGl({ lost = false, fb = null, pixel = [10, 20, 30, 255], w = 600, h = 300, throwOn = false } = {}) {
    const reads = [];
    return {
        reads,
        drawingBufferWidth: w,
        drawingBufferHeight: h,
        FRAMEBUFFER_BINDING: 1, RGBA: 2, UNSIGNED_BYTE: 3,
        isContextLost: () => lost,
        getParameter: () => fb,
        readPixels(x, y, _w, _h, _f, _t, out) { if (throwOn) throw new Error('boom'); reads.push([x, y]); out.set(pixel); },
        getError: () => 0,
    };
}

describe('readPixelProbe', () => {
    it('reads nine pixels, flipping y to the bottom-left origin', () => {
        const gl = fakeGl();
        const r = readPixelProbe(gl);
        expect(r.samples).toHaveLength(9);
        expect(r.samples[0]).toEqual({ x: 100, y: 50, r: 10, g: 20, b: 30, a: 255 });
        expect(gl.reads[0]).toEqual([100, 300 - 1 - 50]);
        expect(r.error).toBeUndefined();
    });
    it('reports a lost context, a foreign framebuffer and a throwing read without throwing itself', () => {
        expect(readPixelProbe(fakeGl({ lost: true })).error).toMatch(/lost/);
        expect(readPixelProbe(fakeGl({ fb: {} })).error).toMatch(/framebuffer/);
        const t = readPixelProbe(fakeGl({ throwOn: true }));
        expect(t.error).toBe('boom');
        expect(t.samples).toEqual([]);
    });
});

describe('probe record and auto-open', () => {
    beforeEach(() => { resetPixelState(); resetForTests(); });
    it('keeps the first probe and the newest ones', () => {
        for (let i = 0; i < 7; i++) addProbe({ n: i });
        expect(getPixelState().probes.map((p) => p.n)).toEqual([0, 4, 5, 6]);
    });
    it('stores the retry', () => {
        setRetry({ at: 5, reason: 'x', before: {}, after: null, persisted: false });
        expect(getPixelState().retry.reason).toBe('x');
    });
    it('asks for the panel once per reason', () => {
        const fn = vi.fn();
        onOpenRequest(fn);
        expect(autoOpen('canvas-empty')).toBe(true);
        expect(autoOpen('canvas-empty')).toBe(false);
        expect(autoOpen('no-frame')).toBe(true);
        expect(fn).toHaveBeenCalledTimes(2);
    });
});

describe('formatCounter', () => {
    it('prints the one-line counter', () => {
        expect(formatCounter({ fps: 59.4, frameMs: 16.71, scale: 2.6, tiles: 14, entDrawn: 37, entTotal: 52, failed: 0 })).toBe('59 fps 16.7ms | x2.6 | tiles 14 | ent 37/52');
    });
    it('appends F<n> only for failed frames and survives missing numbers', () => {
        expect(formatCounter({ fps: 30, frameMs: 33.3, scale: 2.55, tiles: 0, entDrawn: 0, entTotal: 0, failed: 12 })).toBe('30 fps 33.3ms | x2.55 | tiles 0 | ent 0/0 | F12');
        expect(formatCounter({})).toBe('- fps -ms | x- | tiles - | ent -/-');
    });
    it('is shown by ?counter=1 only (?fps=N is the frame cap)', () => {
        expect(counterWanted({ counter: '1' })).toBe(true);
        expect(counterWanted({ fps: '15' })).toBe(false);
        expect(counterWanted({})).toBe(false);
        expect(counterWanted(null)).toBe(false);
    });
});

describe('createFpsCounter', () => {
    it('writes text on the timer, only when it changed, and removes itself', () => {
        const doc = makeFakeDocument();
        doc.hidden = false;
        let tick = null;
        const win = { setInterval: (fn) => { tick = fn; return 1; }, clearInterval: vi.fn() };
        let fps = 60;
        const c = createFpsCounter({ read: () => ({ fps, frameMs: 16.7, scale: 2, tiles: 1, entDrawn: 1, entTotal: 2, failed: 0 }), win, doc });
        expect(c.el.textContent).toBe('60 fps 16.7ms | x2 | tiles 1 | ent 1/2');
        fps = 45;
        tick();
        expect(c.el.textContent).toContain('45 fps');
        expect(c.el.style.cssText).toContain('pointer-events:none');
        c.dispose();
        expect(win.clearInterval).toHaveBeenCalled();
    });
});

describe('safe GL flag', () => {
    const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
    it('reads and writes the flag, tolerating a missing storage', () => {
        const s = store();
        expect(readSafeGlFlag(s)).toBe(false);
        expect(writeSafeGlFlag(s, true)).toBe(true);
        expect(s.m.get(SAFE_GL_KEY)).toBe('1');
        expect(readSafeGlFlag(s)).toBe(true);
        expect(readSafeGlFlag(null)).toBe(false);
        expect(writeSafeGlFlag(null, true)).toBe(false);
    });
    it('honours the stored flag, and ?safegl=1 / ?safegl=0 override it', () => {
        const s = store();
        expect(resolveSafeGl({}, s)).toEqual({ safe: false, stored: false, source: 'none' });
        expect(resolveSafeGl({ safegl: '1' }, s)).toEqual({ safe: true, stored: true, source: 'url' });
        expect(resolveSafeGl({}, s)).toEqual({ safe: true, stored: true, source: 'flag' });
        expect(resolveSafeGl({ safegl: '0' }, s)).toEqual({ safe: false, stored: false, source: 'url' });
        expect(resolveSafeGl({}, s).safe).toBe(false);
    });
});

describe('safe rung floor', () => {
    it('starts at the floor and never climbs above it', () => {
        const c = new ScaleController({ dpr: 2.6, minRung: 1 });
        expect(c.rung).toBe(1);
        expect(c.scale).toBeCloseTo(2.6 * 0.85, 1);
        let now = 0;
        for (let i = 0; i < 4000; i++) { now += 16.7; c.frame(16.7, now, 2); }
        expect(c.rung).toBe(1);
    });
    it('is rung 0 without a floor', () => {
        expect(new ScaleController({ dpr: 2 }).rung).toBe(0);
    });
});

describe('panel lines for the probe', () => {
    it('prints the context attributes and the pixel record', () => {
        const ctx = contextLines({ attributes: { alpha: true, antialias: false, preserveDrawingBuffer: true, premultipliedAlpha: true, depth: true, stencil: true, powerPreference: 'high-performance' }, drawingBuffer: { w: 975, h: 2112 }, lost: false, safe: true }).join('\n');
        for (const n of ['preserveDrawingBuffer yes', 'antialias no', 'drawing buffer 975x2112', 'gl.isContextLost() no', 'safe GL config yes']) expect(ctx).toContain(n);
        const text = pixelLines({
            safe: { active: true, source: 'flag', stored: true },
            probes: [{ tag: 'first', afterMs: 3010, verdict: 'empty', reason: 'blank', entities: 4, w: 975, h: 2112, transparent: 9, paper: 0, summary: '1,2=0,0,0,0' }, { tag: 'after-retry', afterMs: 3100, verdict: 'ok', entities: 4, w: 975, h: 2112, transparent: 0, paper: 0, summary: '1,2=9,9,9,255' }],
            retry: { at: 3500, reason: 'canvas empty', before: {}, after: { verdict: 'ok', summary: '1,2=9,9,9,255' }, persisted: true },
        }).join('\n');
        for (const n of ['safe GL active yes', 'EMPTY (blank)', '#2 after-retry', '1,2=0,0,0,0', 'retry with safe GL: done', 'after the retry: ok', 'stored for next start yes']) expect(text).toContain(n);
        expect(pixelLines({ probes: [], retry: null, safe: {} }).join('\n')).toContain('retry with safe GL: none');
        expect(pixelLines(null)).toEqual([]);
    });
});
