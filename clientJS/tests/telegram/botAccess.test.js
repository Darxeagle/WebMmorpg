import { describe, it, expect } from 'vitest';
import { createBotAccess } from '../../src/telegram/botAccess.js';
import { callIfSupported, supports } from '../../src/telegram/shell.js';

function webApp(over = {}) {
    const calls = { write: [], link: [], on: [], off: [] };
    const app = {
        calls,
        version: '8.0',
        isVersionAtLeast: (v) => Number.parseFloat(String(app.version)) >= Number.parseFloat(v),
        requestWriteAccess: (cb) => { calls.write.push(cb); },
        openTelegramLink: (url) => { calls.link.push(url); },
        onEvent: (name, fn) => { calls.on.push([name, fn]); },
        offEvent: (name, fn) => { calls.off.push([name, fn]); },
        ...over,
    };
    return app;
}

const tgState = (user, over = {}) => ({ inTelegram: true, platform: 'android', version: '8.0', initData: 'secret-launch-data', user, ...over });

describe('createBotAccess: reading the launch data', () => {
    it('inTelegram and the user id come from window.__tg', () => {
        const access = createBotAccess({ win: { __tg: tgState({ id: 123456789 }) } });
        expect(access.inTelegram()).toBe(true);
        expect(access.userId()).toBe('123456789');
        const outside = createBotAccess({ win: { __tg: { inTelegram: false } } });
        expect(outside.inTelegram()).toBe(false);
        expect(outside.userId()).toBe('');
        expect(createBotAccess({ win: {} }).inTelegram()).toBe(false);
    });

    it('allowsWriteToPm is true only for a real boolean true in the signed user', () => {
        const allows = (user) => createBotAccess({ win: { __tg: tgState(user) } }).allowsWriteToPm();
        expect(allows({ id: 1, allows_write_to_pm: true })).toBe(true);
        expect(allows({ id: 1, allows_write_to_pm: false })).toBe(false);
        expect(allows({ id: 1 })).toBe(false);
        expect(allows({ id: 1, allows_write_to_pm: 'true' })).toBe(false);
        expect(allows(null)).toBe(false);
    });

    it('works from Telegram.WebApp when the shell did not publish window.__tg', () => {
        const app = webApp();
        app.platform = 'ios';
        app.initDataUnsafe = { user: { id: 42, allows_write_to_pm: true } };
        const access = createBotAccess({ win: { Telegram: { WebApp: app } } });
        expect(access.inTelegram()).toBe(true);
        expect(access.userId()).toBe('42');
        expect(access.allowsWriteToPm()).toBe(true);
    });

    it('never reads or returns the signed launch string', () => {
        const access = createBotAccess({ win: { __tg: tgState({ id: 1 }) } });
        for (const key of Object.keys(access)) expect(String(access[key]())).not.toContain('secret-launch-data');
    });
});

describe('createBotAccess: calls into Telegram', () => {
    it('requestWriteAccess needs Bot API 6.9 and hands over the answer as a boolean', () => {
        const app = webApp({ version: '7.0' });
        const access = createBotAccess({ win: { __tg: tgState({ id: 1 }), Telegram: { WebApp: app } } });
        expect(access.canRequestWriteAccess()).toBe(true);
        const answers = [];
        access.requestWriteAccess((a) => answers.push(a));
        app.calls.write[0](true);
        app.calls.write[0](false);
        app.calls.write[0](undefined);
        expect(answers).toEqual([true, false, false]);
    });

    it('an old client (6.8) has no write-access button and no call is made', () => {
        const app = webApp({ version: '6.8' });
        const access = createBotAccess({ win: { Telegram: { WebApp: app } } });
        expect(access.canRequestWriteAccess()).toBe(false);
        access.requestWriteAccess(() => {});
        expect(app.calls.write).toHaveLength(0);
    });

    it('a page with no WebApp does nothing and never throws', () => {
        const access = createBotAccess({ win: { __tg: tgState({ id: 1 }) } });
        expect(access.canRequestWriteAccess()).toBe(false);
        expect(() => access.requestWriteAccess(() => {})).not.toThrow();
        expect(() => access.openBot('https://t.me/x')).not.toThrow();
        expect(typeof access.onActivated(() => {})).toBe('function');
    });

    it('openBot uses WebApp.openTelegramLink, and a throwing client is tolerated', () => {
        const app = webApp();
        createBotAccess({ win: { Telegram: { WebApp: app } } }).openBot('https://t.me/x?start=game');
        expect(app.calls.link).toEqual(['https://t.me/x?start=game']);
        const broken = webApp({ openTelegramLink: () => { throw new Error('boom'); } });
        const warn = console.warn;
        console.warn = () => {};
        try {
            expect(() => createBotAccess({ win: { Telegram: { WebApp: broken } } }).openBot('https://t.me/x')).not.toThrow();
        } finally {
            console.warn = warn;
        }
    });

    it('onActivated subscribes to Telegram\'s activated event and returns the unsubscribe', () => {
        const app = webApp();
        const access = createBotAccess({ win: { Telegram: { WebApp: app } } });
        const fn = () => {};
        const off = access.onActivated(fn);
        expect(app.calls.on).toEqual([['activated', fn]]);
        off();
        expect(app.calls.off).toEqual([['activated', fn]]);
    });

    it('a client that does not know the event is tolerated', () => {
        const app = webApp({ onEvent: () => { throw new Error('unknown event'); }, offEvent: () => { throw new Error('nope'); } });
        const access = createBotAccess({ win: { Telegram: { WebApp: app } } });
        const off = access.onActivated(() => {});
        expect(() => off()).not.toThrow();
    });
});

describe('callIfSupported and supports (shell.js: the one version guard)', () => {
    it('callIfSupported runs fn only when the version is enough, never throws', () => {
        const app = webApp({ version: '6.9' });
        const ran = [];
        callIfSupported(app, '6.9', () => ran.push('6.9'));
        callIfSupported(app, '7.0', () => ran.push('7.0'));
        callIfSupported(app, null, () => ran.push('any'));
        callIfSupported(null, null, () => ran.push('none'));
        expect(ran).toEqual(['6.9', 'any']);
    });

    it('supports answers the same question without running anything', () => {
        const app = webApp({ version: '6.9' });
        expect(supports(app, '6.9')).toBe(true);
        expect(supports(app, '7.0')).toBe(false);
        expect(supports(app, null)).toBe(true);
        expect(supports(null, null)).toBe(false);
        expect(supports(undefined, '6.9')).toBe(false);
    });

    it('a client without isVersionAtLeast, or one that throws, supports nothing versioned and still takes unversioned calls', () => {
        const noCheck = webApp({ isVersionAtLeast: undefined });
        expect(supports(noCheck, '6.9')).toBe(false);
        expect(supports(noCheck, null)).toBe(true);
        const throwing = webApp({ isVersionAtLeast: () => { throw new Error('boom'); } });
        expect(supports(throwing, '6.9')).toBe(false);
        const ran = [];
        callIfSupported(throwing, '6.9', () => ran.push('x'));
        expect(ran).toEqual([]);
    });
});

describe('createBotAccess: the write-access version (6.9) is checked in one place', () => {
    it('the popup is offered from 6.9 on, in both the question and the call', () => {
        for (const [version, expected] of [['6.8', false], ['6.9', true], ['7.0', true]]) {
            const app = webApp({ version });
            const access = createBotAccess({ win: { Telegram: { WebApp: app } } });
            access.requestWriteAccess(() => {});
            expect([version, access.canRequestWriteAccess(), app.calls.write.length === 1]).toEqual([version, expected, expected]);
        }
    });

    it('a 6.9+ client with no requestWriteAccess function, or whose version check throws, has no popup', () => {
        expect(createBotAccess({ win: { Telegram: { WebApp: webApp({ requestWriteAccess: undefined }) } } }).canRequestWriteAccess()).toBe(false);
        const throwing = webApp({ isVersionAtLeast: () => { throw new Error('boom'); } });
        expect(createBotAccess({ win: { Telegram: { WebApp: throwing } } }).canRequestWriteAccess()).toBe(false);
    });
});
