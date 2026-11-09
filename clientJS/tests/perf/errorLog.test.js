import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    record, getEntries, getErrorCount, onError, stamp, getStamps, registerProbe, collectProbes, registerAction, runAction, requestOpen,
    onOpenRequest, install, describe as describeValue, forceError, resetForTests, MAX_ENTRIES,
    setPanelOpen, isPanelOpen, onPanelState, setGuiBadge, isGuiBadge, onGuiBadgeChange,
} from '../../src/perf/errorLog.js';

function fakeWin() {
    const listeners = {};
    const calls = [];
    const win = {
        listeners,
        addEventListener(t, fn, capture) { (listeners[t] ||= []).push({ fn, capture }); },
        dispatch(t, ev) { (listeners[t] || []).forEach((l) => l.fn(ev)); },
        console: {
            error(...a) { calls.push(['error', a]); },
            warn(...a) { calls.push(['warn', a]); },
        },
        calls,
    };
    return win;
}

beforeEach(() => resetForTests());

describe('errorLog', () => {
    it('keeps the last 30 messages and merges identical ones into a counter', () => {
        for (let i = 0; i < 40; i++) record('warn', `m${i}`);
        expect(getEntries()).toHaveLength(MAX_ENTRIES);
        expect(getEntries()[0].text).toBe('m10');
        record('warn', 'm39');
        record('warn', 'm39');
        const last = getEntries()[getEntries().length - 1];
        expect(last.text).toBe('m39');
        expect(last.count).toBe(3);
        expect(getEntries()).toHaveLength(MAX_ENTRIES);
    });

    it('counts and announces only errors (warnings are kept but silent)', () => {
        const seen = [];
        onError((e) => seen.push(e.text));
        record('warn', 'just a warning');
        expect(getErrorCount()).toBe(0);
        record('error', 'boom');
        record('error', 'boom');
        expect(getErrorCount()).toBe(2);
        expect(seen).toEqual(['boom', 'boom']);
        expect(getEntries().find((e) => e.text === 'boom').count).toBe(2);
    });

    it('a failing listener does not break the collector', () => {
        onError(() => { throw new Error('listener'); });
        expect(() => record('error', 'x')).not.toThrow();
        expect(getErrorCount()).toBe(1);
    });

    it('installs once: window error, resource error, unhandled rejection and wrapped console.error / warn', () => {
        const win = fakeWin();
        expect(install(win)).toBe(true);
        expect(install(win)).toBe(false);
        expect(win.listeners.error[0].capture).toBe(true); // failed <script>/<img> loads do not bubble
        win.dispatch('error', { message: 'x is not defined', filename: 'https://h/play/app-ABC.js', lineno: 3, colno: 9, error: new Error('x is not defined') });
        win.dispatch('error', { target: { tagName: 'SCRIPT', src: 'https://h/chunk.js' } });
        win.dispatch('unhandledrejection', { reason: new TypeError('nope') });
        win.console.error('a', { b: 1 });
        win.console.warn('careful');
        const texts = getEntries().map((e) => `${e.level}:${e.text}`);
        expect(texts.some((t) => t.startsWith('error:Error: x is not defined') && t.includes('app-ABC.js:3:9'))).toBe(true);
        expect(texts).toContain('error:resource failed: <script> https://h/chunk.js');
        expect(texts.some((t) => t.startsWith('error:unhandled rejection: TypeError: nope'))).toBe(true);
        expect(texts).toContain('error:a {"b":1}');
        expect(texts).toContain('warn:careful');
        expect(getErrorCount()).toBe(4);
        expect(win.calls.map((c) => c[0])).toEqual(['error', 'warn']); // the originals still run
    });

    it('describes errors, strings, objects and unprintable values', () => {
        expect(describeValue(new RangeError('bad'))).toMatch(/^RangeError: bad/);
        expect(describeValue('plain')).toBe('plain');
        expect(describeValue({ a: 1 })).toBe('{"a":1}');
        const cyc = {}; cyc.self = cyc;
        expect(describeValue(cyc)).toBe('[unprintable]');
        expect(describeValue(undefined)).toBe('undefined');
    });

    it('keeps the first time stamp of a moment', () => {
        const spy = vi.spyOn(performance, 'now');
        spy.mockReturnValueOnce(100).mockReturnValueOnce(250);
        stamp('first-draw');
        stamp('first-draw');
        expect(getStamps()['first-draw']).toBe(100);
        spy.mockRestore();
    });

    it('collects probes and survives a throwing one', () => {
        registerProbe('good', () => ({ n: 1 }));
        registerProbe('bad', () => { throw new Error('probe failed'); });
        const out = collectProbes();
        expect(out.good).toEqual({ n: 1 });
        expect(out.bad.error).toMatch(/probe failed/);
    });

    it('unregisters a probe only when it is still the registered one', () => {
        const a = () => 1;
        const b = () => 2;
        const offA = registerProbe('p', a);
        registerProbe('p', b);
        offA();
        expect(collectProbes().p).toBe(2);
    });

    it('runs named actions and open requests', () => {
        registerAction('x', (v) => v * 2);
        expect(runAction('x', 4)).toBe(8);
        expect(() => runAction('missing')).toThrow(/no debug action/);
        let opened = 0;
        onOpenRequest(() => { opened++; });
        requestOpen();
        expect(opened).toBe(1);
    });

    it('forceError: console and decode hooks work, unknown kinds say what exists', () => {
        const win = { createImageBitmap: () => 'real' };
        expect(forceError('decode', win)).toMatch(/now throws/);
        const stub = win.createImageBitmap();
        stub.catch(() => {});
        expect(stub).toBeInstanceOf(Promise);
        expect(forceError('decode:off', win)).toMatch(/restored/);
        expect(win.createImageBitmap()).toBe('real');
        registerAction('break-render', (stage) => `broke ${stage}`);
        expect(forceError('render:bodies', win)).toBe('broke bodies');
        expect(() => forceError('nonsense', win)).toThrow(/unknown kind/);
    });
});

describe('panel state and badge owner (D21)', () => {
    beforeEach(() => resetForTests());

    it('tells the listeners when the DOM panel opens and closes, once per change', () => {
        const seen = [];
        const off = onPanelState((open) => seen.push(open));
        expect(isPanelOpen()).toBe(false);
        setPanelOpen(true);
        setPanelOpen(true);
        expect(isPanelOpen()).toBe(true);
        setPanelOpen(false);
        expect(seen).toEqual([true, false]);
        off();
        setPanelOpen(true);
        expect(seen.length).toBe(2);
    });

    it('a throwing listener does not break the others', () => {
        const seen = [];
        onPanelState(() => { throw new Error('x'); });
        onPanelState((o) => seen.push(o));
        setPanelOpen(true);
        expect(seen).toEqual([true]);
    });

    it('tracks who draws the badge', () => {
        const seen = [];
        onGuiBadgeChange((on) => seen.push(on));
        expect(isGuiBadge()).toBe(false);
        setGuiBadge(true);
        setGuiBadge(true);
        setGuiBadge(false);
        expect(seen).toEqual([true, false]);
    });
});
