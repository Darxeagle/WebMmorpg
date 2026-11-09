import { describe, it, expect } from 'vitest';
import { resolveConfig, PROD_SERVER, PROD_STATIC, wsUrlFor, isLocalHost, cleanUrl } from '../../src/net/config.js';
import { Clock } from '../../src/net/clock.js';
import * as tg from '../../src/net/telegramEnv.js';

const loc = (search = '', hostname = 'localhost', origin = 'http://localhost:8090') => ({ search, hostname, origin });

describe('resolveConfig', () => {
    it('local dev defaults: server on :5000 of the same host, static = the page origin; localhost stays localhost', () => {
        const c = resolveConfig({ location: loc() });
        expect(c.apiBase).toBe('http://localhost:5000');
        expect(c.wsUrl).toBe('ws://localhost:5000/ws');
        expect(c.staticBase).toBe('http://localhost:8090');
        expect(c.telegramAutologin).toBe(true);
        expect(c.traceNet).toBe(false);
        expect(resolveConfig({ location: loc('', '127.0.0.1', 'http://127.0.0.1:8090') }).apiBase).toBe('http://127.0.0.1:5000');
    });

    it('any other host defaults to the production URLs (Godot release defaults)', () => {
        const c = resolveConfig({ location: loc('', 'game.example.org', 'https://game.example.org') });
        expect(c.apiBase).toBe(PROD_SERVER);
        expect(c.staticBase).toBe(PROD_STATIC);
        expect(c.wsUrl).toBe('wss://webrpg-server.darxeagle.com/ws');
    });

    it('query beats window.__CONFIG__ beats defaults', () => {
        const injected = { server: 'https://inj.example/', static: 'https://static.inj.example' };
        let c = resolveConfig({ location: loc('', 'x.org', 'https://x.org'), injected });
        expect(c.apiBase).toBe('https://inj.example');
        expect(c.staticBase).toBe('https://static.inj.example');
        c = resolveConfig({ location: loc('?server=http://192.168.1.2:5000/&static=http://192.168.1.2:8082', 'x.org'), injected });
        expect(c.apiBase).toBe('http://192.168.1.2:5000');
        expect(c.staticBase).toBe('http://192.168.1.2:8082');
        expect(c.wsUrl).toBe('ws://192.168.1.2:5000/ws');
        // each value resolves on its own
        c = resolveConfig({ location: loc('?server=http://a:5000', 'x.org'), injected });
        expect(c.staticBase).toBe('https://static.inj.example');
    });

    it('ignores overrides that are not http(s) URLs', () => {
        const c = resolveConfig({ location: loc('?server=javascript:alert(1)&static=data:text/html,x') });
        expect(c.apiBase).toBe('http://localhost:5000');
        expect(c.staticBase).toBe('http://localhost:8090');
        expect(cleanUrl('ftp://x')).toBe('');
        expect(cleanUrl('')).toBe('');
        expect(cleanUrl(undefined)).toBe('');
    });

    it('flags: tglogin=0 and trace-net', () => {
        expect(resolveConfig({ location: loc('?tglogin=0') }).telegramAutologin).toBe(false);
        expect(resolveConfig({ location: loc('?tglogin=1') }).telegramAutologin).toBe(true);
        expect(resolveConfig({ location: loc('?trace-net') }).traceNet).toBe(true);
        expect(resolveConfig({ location: loc('?trace-net=0') }).traceNet).toBe(false);
        expect(resolveConfig({ location: loc('?perf=1&x=%20y') }).query).toEqual({ perf: '1', x: ' y' });
    });

    it('enter=1 (the bot\'s "Enter the game" button) is the only spelling that turns direct entry on', () => {
        expect(resolveConfig({ location: loc('?enter=1') }).enterDirect).toBe(true);
        expect(resolveConfig({ location: loc('?x=2&enter=1&server=http://a:1') }).enterDirect).toBe(true);
        expect(resolveConfig({ location: loc('') }).enterDirect).toBe(false);
        for (const q of ['?enter', '?enter=', '?enter=0', '?enter=true', '?enter=11', '?reenter=1']) expect(resolveConfig({ location: loc(q) }).enterDirect).toBe(false);
    });

    it('works with nothing at all (node)', () => {
        expect(resolveConfig().apiBase).toBe(PROD_SERVER);
    });

    it('helpers', () => {
        expect(wsUrlFor('https://a')).toBe('wss://a/ws');
        expect(wsUrlFor('http://a:1')).toBe('ws://a:1/ws');
        expect(isLocalHost('app.localhost')).toBe(true);
        expect(isLocalHost('[::1]')).toBe(true);
        expect(isLocalHost('localhost.evil.com')).toBe(false);
    });
});

describe('Clock', () => {
    function make(startLocal = 1_000_000) {
        const state = { local: startLocal };
        return { state, clock: new Clock({ now: () => state.local }) };
    }

    it('now() is server time after a sample: offset = serverTime - local', () => {
        const { clock } = make();
        expect(clock.now()).toBe(1_000_000);
        clock.syncToServer(1_005_000);
        expect(clock.offset).toBe(5000);
        expect(clock.now()).toBe(1_005_000);
    });

    it('keeps the lowest-RTT sample of the last 5', () => {
        const { state, clock } = make();
        clock.addSample(1_000_100, 200); // offset 100... measured at local 1_000_000
        expect(clock.offset).toBe(100);
        state.local += 3000;
        clock.addSample(1_003_090, 20); // offset 90, best rtt
        expect(clock.offset).toBe(90);
        state.local += 3000;
        clock.addSample(1_006_300, 300); // offset 300, worse: ignored
        expect(clock.offset).toBe(90);
        // after 5 more worse samples the good one leaves the window
        for (let i = 0; i < 5; i++) {
            state.local += 3000;
            clock.addSample(state.local + 40, 100);
        }
        expect(clock.offset).toBe(40);
    });

    it('a sample without RTT (AuthResult) is used until a Pong gives a real one', () => {
        const { state, clock } = make();
        clock.syncToServer(1_000_500);
        expect(clock.offset).toBe(500);
        state.local += 10;
        clock.addSample(state.local + 450, 80);
        expect(clock.offset).toBe(450);
    });

    it('ignores garbage and reset() forgets the samples', () => {
        const { clock } = make();
        clock.addSample(NaN, 1);
        clock.addSample(undefined, 1);
        expect(clock.offset).toBe(0);
        clock.addSample(1_000_100, 10);
        clock.reset();
        clock.addSample(1_000_900, 500);
        expect(clock.offset).toBe(900);
    });
});

describe('telegramEnv', () => {
    it('suggestedCharacterName follows the server name rule', () => {
        expect(tg.suggestedCharacterName({ first_name: 'Alex' })).toBe('Alex');
        expect(tg.suggestedCharacterName({ first_name: 'Anna Maria' })).toBe('Anna_Maria');
        expect(tg.suggestedCharacterName({ first_name: 'A very long first name indeed' })).toBe('A_very_long_firs');
        expect(tg.suggestedCharacterName({ first_name: 'Al', username: 'alex_99' })).toBe('alex_99');
        expect(tg.suggestedCharacterName({ first_name: 'Андрей', username: 'andrey' })).toBe('andrey');
        expect(tg.suggestedCharacterName({ first_name: 'J!o#e' })).toBe('Joe');
        expect(tg.suggestedCharacterName({ first_name: '  Bob  ' })).toBe('Bob');
        expect(tg.suggestedCharacterName({ first_name: 'Al' })).toBe('');
        expect(tg.suggestedCharacterName({})).toBe('');
        expect(tg.suggestedCharacterName(null)).toBe('');
    });

    it('userId is a decimal string without a decimal point', () => {
        expect(tg.userId({ id: 999000111 })).toBe('999000111');
        expect(tg.userId({ id: 5000000000.0 })).toBe('5000000000');
        expect(tg.userId({})).toBe('');
        expect(tg.userId({ id: 'x' })).toBe('');
        expect(tg.userId(null)).toBe('');
    });

    it('reads the __tg shape; everything is "no" outside Telegram', () => {
        const shell = { inTelegram: true, platform: 'android', initData: 'a=b&hash=c', user: { id: 1, first_name: 'X' } };
        expect(tg.inTelegram(shell)).toBe(true);
        expect(tg.platform(shell)).toBe('android');
        expect(tg.initData(shell)).toBe('a=b&hash=c');
        expect(tg.user(shell)).toEqual({ id: 1, first_name: 'X' });
        expect(tg.user({ user: '{"id":2}' })).toEqual({ id: 2 });
        expect(tg.user({ user: 'not json' })).toEqual({});
        expect(tg.user({ user: '[1]' })).toEqual({});
        expect(tg.user({})).toEqual({});
        for (const none of [undefined, null, {}, { inTelegram: false, platform: 'x' }]) {
            expect(tg.inTelegram(none)).toBe(false);
            expect(tg.platform(none)).toBe('');
        }
        expect(tg.initData({})).toBe('');
    });

    it('readTg prefers window.__tg and falls back to Telegram.WebApp', () => {
        expect(tg.readTg({ __tg: { inTelegram: true, initData: 'x' } }).initData).toBe('x');
        const viaApp = tg.readTg({ Telegram: { WebApp: { platform: 'ios', initData: 'q', version: '8', initDataUnsafe: { user: { id: 3 }, start_param: 'p' } } } });
        expect(viaApp).toMatchObject({ inTelegram: true, platform: 'ios', initData: 'q', user: { id: 3 }, startParam: 'p' });
        expect(tg.readTg({ Telegram: { WebApp: { platform: 'unknown', initData: '' } } }).inTelegram).toBe(false);
        expect(tg.readTg({})).toEqual({});
        expect(tg.readTg({ Telegram: {} })).toEqual({});
    });

    it('headerBand reads the Telegram header row, with the button room only while there is a row', () => {
        expect(tg.headerBand({})).toEqual({ top: 0, height: 0, left: 0, right: 0 });
        expect(tg.headerBand({ __tgHeader: { top: 24, height: 0 } })).toEqual({ top: 24, height: 0, left: 0, right: 0 });
        expect(tg.headerBand({ __tgHeader: { top: 24, height: 34 } })).toEqual({ top: 24, height: 34, left: 90, right: 90 });
        expect(tg.headerBand({ __tgHeader: { top: 9999, height: 34, left: 70, right: 'x' } })).toEqual({ top: 200, height: 34, left: 70, right: 0 });
    });

    it('safeInsets clamps and zeroes garbage', () => {
        expect(tg.safeInsets({ top: 20, right: 0, bottom: 34, left: 5 })).toEqual({ top: 20, right: 0, bottom: 34, left: 5 });
        expect(tg.safeInsets({ top: 9999, bottom: -4, left: 'x' })).toEqual({ top: 200, right: 0, bottom: 0, left: 0 });
        expect(tg.safeInsets(undefined)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    });
});
