import { describe, it, expect } from 'vitest';
import { detectLaunch, wantsFullscreen, mergeSafeArea, startTelegramShell, headerSides, PAPER, SIMULATED_HEADER } from '../../src/telegram/shell.js';
import { MAX_INSET_CSS } from '../../src/net/telegramEnv.js';
import { readTg, safeInsets, headerBand, DEFAULT_HEADER_SIDE_CSS } from '../../src/net/telegramEnv.js';
import { FakeNode, makeFakeDocument } from '../ui/fakeDom.js';

describe('detectLaunch', () => {
    it('is false for a plain page', () => {
        expect(detectLaunch({ hash: '', userAgent: 'Mozilla/5.0 Chrome' }).launched).toBe(false);
    });

    it('recognises the URL hash, the proxy, stored params and the user agent', () => {
        expect(detectLaunch({ hash: '#tgWebAppPlatform=android&tgWebAppVersion=7.0' })).toEqual({ launched: true, platform: 'android' });
        expect(detectLaunch({ hash: '#tgWebAppData=abc' }).launched).toBe(true);
        expect(detectLaunch({ hasWebviewProxy: true }).launched).toBe(true);
        expect(detectLaunch({ hasStoredParams: true }).launched).toBe(true);
        expect(detectLaunch({ userAgent: 'Foo Telegram/10' }).launched).toBe(true);
    });
});

describe('wantsFullscreen', () => {
    it('defaults to phones and honours ?tgfullscreen', () => {
        expect(wantsFullscreen('', 'android')).toBe(true);
        expect(wantsFullscreen('', 'ios')).toBe(true);
        expect(wantsFullscreen('', 'tdesktop')).toBe(false);
        expect(wantsFullscreen('?tgfullscreen=0', 'android')).toBe(false);
        expect(wantsFullscreen('?tgfullscreen=1', 'weba')).toBe(true);
    });
});

describe('mergeSafeArea', () => {
    it('takes the larger of Telegram (device + content) and env(), rounded and capped', () => {
        const out = mergeSafeArea({ top: 20, bottom: 5 }, { top: 40 }, { top: 10, bottom: 34.4, left: 8 });
        expect(out).toEqual({ top: 60, right: 0, bottom: 34, left: 8 });
        expect(mergeSafeArea({ top: 9999 }, null, null).top).toBe(MAX_INSET_CSS);
        expect(mergeSafeArea(null, null, null)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    });

    it('is what telegramEnv.safeInsets reads back', () => {
        expect(safeInsets(mergeSafeArea({ top: 12 }, {}, {})).top).toBe(12);
    });
});

function fakeEnv({ hash = '', search = '', webApp = null, ua = 'Chrome' } = {}) {
    const calls = [];
    const win = new FakeNode('window');
    win.location = { hash, search };
    win.navigator = { userAgent: ua };
    win.sessionStorage = { getItem: () => null };
    win.Event = class { constructor(type) { this.type = type; } };
    win.dispatchEvent = (e) => win.dispatch(e.type);
    win.getComputedStyle = () => ({ paddingTop: '0px', paddingRight: '0px', paddingBottom: '0px', paddingLeft: '0px' });
    win.setTimeout = (fn) => { calls.push(['timeout']); return 1; };
    if (webApp) win.Telegram = { WebApp: webApp };
    const doc = makeFakeDocument();
    doc.head = new FakeNode('head');
    doc.documentElement = new FakeNode('html');
    doc.body = new FakeNode('body');
    return { win, doc, calls };
}

function fakeWebApp(version, extra = {}) {
    const log = [];
    const app = {
        platform: 'android', version, initData: 'query_id=1', initDataUnsafe: { user: { id: 5, first_name: 'Ann' }, start_param: 'p' },
        safeAreaInset: { top: 24, right: 0, bottom: 10, left: 0 }, contentSafeAreaInset: { top: 30 },
        isVersionAtLeast: (v) => parseFloat(version) >= parseFloat(v),
        expand: () => log.push('expand'),
        disableVerticalSwipes: () => log.push('swipes'),
        setHeaderColor: (c) => log.push('header ' + c),
        setBackgroundColor: (c) => log.push('bg ' + c),
        setBottomBarColor: (c) => log.push('bar ' + c),
        requestFullscreen: () => log.push('fullscreen'),
        ready: () => log.push('ready'),
        onEvent: (name) => log.push('on ' + name),
        ...extra,
    };
    return { app, log };
}

describe('startTelegramShell', () => {
    it('does nothing outside Telegram: no script, no class, empty __tg', async () => {
        const { win, doc } = fakeEnv();
        const h = startTelegramShell({ win, doc });
        await h.ready;
        expect(win.__tg.inTelegram).toBe(false);
        expect(win.__tgSafeArea).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
        expect(headerBand(win).height).toBe(0); // no header outside Telegram
        expect(doc.head.children.length).toBe(0);
        expect(doc.documentElement.classList.contains('tg')).toBe(false);
        h.appReady(); // a no-op
    });

    it('?tgheader=1 simulates the Telegram header in a plain browser (a status bar + the Close / menu row)', async () => {
        const { win, doc } = fakeEnv({ search: '?tgheader=1' });
        await startTelegramShell({ win, doc }).ready;
        expect(win.__tg.inTelegram).toBe(false);
        expect(win.__tgHeader).toEqual(SIMULATED_HEADER);
        expect(win.__tgSafeArea.top).toBe(SIMULATED_HEADER.top + SIMULATED_HEADER.height);
        expect(headerBand(win)).toEqual(SIMULATED_HEADER);
    });

    it('inside Telegram it publishes the header row: the device inset above, the content inset as its height', async () => {
        const { app } = fakeWebApp('8.0');
        const { win, doc } = fakeEnv({ hash: '#tgWebAppPlatform=android', webApp: app });
        await startTelegramShell({ win, doc }).ready;
        expect(win.__tgHeader).toEqual({ top: 24, height: 30, left: 96, right: 96 });
        expect(headerBand(win)).toEqual({ top: 24, height: 30, left: 96, right: 96 });
    });

    it('gives the Close button more room when its label is not English ("Закрыть" is wider than "Close")', () => {
        expect(headerSides('ru')).toEqual({ left: 118, right: 96 });
        expect(headerSides('en')).toEqual({ left: 96, right: 96 });
        expect(headerSides('en-GB')).toEqual({ left: 96, right: 96 });
        expect(headerSides(undefined)).toEqual({ left: 96, right: 96 });
    });

    it('inside Telegram sets everything up per version, publishes __tg / __tgSafeArea and calls ready on appReady', async () => {
        const { app, log } = fakeWebApp('8.0');
        const { win, doc } = fakeEnv({ hash: '#tgWebAppPlatform=android', webApp: app });
        const h = startTelegramShell({ win, doc });
        await h.ready;
        expect(log).toEqual(expect.arrayContaining(['expand', 'swipes', 'header ' + PAPER, 'bg ' + PAPER, 'bar ' + PAPER, 'fullscreen']));
        expect(log).toContain('on viewportChanged');
        expect(log).not.toContain('ready');
        expect(win.__tg).toMatchObject({ inTelegram: true, platform: 'android', version: '8.0', initData: 'query_id=1', startParam: 'p' });
        expect(readTg(win).user.first_name).toBe('Ann');
        expect(win.__tgSafeArea).toEqual({ top: 54, right: 0, bottom: 10, left: 0 });
        h.appReady();
        expect(log).toContain('ready');
    });

    it('sets the header colours again when the page goes fullscreen or the theme flips', async () => {
        const handlers = {};
        const { app, log } = fakeWebApp('8.0', { onEvent: (name, fn) => { (handlers[name] ||= []).push(fn); } });
        const { win, doc } = fakeEnv({ hash: '#tgWebAppPlatform=ios', webApp: app });
        await startTelegramShell({ win, doc }).ready;
        const headers = () => log.filter((e) => e === 'header ' + PAPER).length;
        expect(headers()).toBe(1);
        handlers.fullscreenChanged.forEach((fn) => fn());
        expect(headers()).toBe(2);
        handlers.themeChanged.forEach((fn) => fn());
        expect(headers()).toBe(3);
        expect(log).toContain('bar ' + PAPER);
    });

    it('skips calls an old client does not have, and survives a throwing one', async () => {
        const { app, log } = fakeWebApp('6.0', { expand: () => { throw new Error('boom'); } });
        const { win, doc } = fakeEnv({ hash: '#tgWebAppPlatform=ios', webApp: app });
        const h = startTelegramShell({ win, doc });
        await h.ready;
        expect(log).not.toContain('swipes');
        expect(log).not.toContain('fullscreen');
        expect(log.some((l) => l.startsWith('header'))).toBe(false);
        expect(win.__tg.inTelegram).toBe(true);
    });

    it('a script that says "not Telegram" (platform unknown) turns the shell off', async () => {
        const { app, log } = fakeWebApp('7.0', { platform: 'unknown' });
        const { win, doc } = fakeEnv({ hash: '#tgWebAppVersion=7.0', webApp: app });
        const h = startTelegramShell({ win, doc });
        await h.ready;
        expect(win.__tg.inTelegram).toBe(false);
        expect(log).toEqual([]);
        expect(doc.documentElement.classList.contains('tg')).toBe(false);
    });

    it('re-dispatches resize when Telegram reports a viewport change', async () => {
        let handler = null;
        const { app } = fakeWebApp('8.0', { onEvent: (name, fn) => { if (name === 'safeAreaChanged') handler = fn; } });
        const { win, doc } = fakeEnv({ hash: '#tgWebAppPlatform=android', webApp: app });
        await startTelegramShell({ win, doc }).ready;
        let resizes = 0;
        win.addEventListener('resize', () => resizes++);
        app.safeAreaInset = { top: 50, right: 0, bottom: 0, left: 0 };
        handler();
        expect(resizes).toBeGreaterThan(0);
        expect(win.__tgSafeArea.top).toBe(80);
    });
});
