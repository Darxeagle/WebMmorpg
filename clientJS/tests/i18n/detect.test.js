import { describe, it, expect } from 'vitest';
import { detectLanguage, matchLanguage, telegramLanguageCode, readEnvironment, saveLanguage } from '../../src/i18n/detect.js';

const ENABLED = ['en', 'ru'];

describe('matchLanguage', () => {
    it('takes the primary subtag of any spelling', () => {
        expect(matchLanguage('ru', ENABLED)).toBe('ru');
        expect(matchLanguage('ru-RU', ENABLED)).toBe('ru');
        expect(matchLanguage('RU_ru', ENABLED)).toBe('ru');
        expect(matchLanguage('  ru ', ENABLED)).toBe('ru');
        expect(matchLanguage('en-GB', ENABLED)).toBe('en');
    });

    it('a language that is not enabled, or nothing, is null', () => {
        expect(matchLanguage('de', ENABLED)).toBe(null);
        expect(matchLanguage('', ENABLED)).toBe(null);
        expect(matchLanguage(null, ENABLED)).toBe(null);
        expect(matchLanguage(undefined, ENABLED)).toBe(null);
    });
});

describe('detectLanguage: the order is ?lang, saved choice, Telegram or browser language, English', () => {
    it('Russian browser language gives Russian', () => {
        expect(detectLanguage({ navigatorLanguage: 'ru-RU', enabled: ENABLED })).toBe('ru');
    });

    it('a language that is not enabled, and no language at all, give English', () => {
        expect(detectLanguage({ navigatorLanguage: 'de-DE', enabled: ENABLED })).toBe('en');
        expect(detectLanguage({ enabled: ENABLED })).toBe('en');
        expect(detectLanguage()).toBe('en');
    });

    it('?lang= wins over everything; ?lang=xx is the pseudo-language', () => {
        expect(detectLanguage({ urlLang: 'ru', stored: 'en', navigatorLanguage: 'en-US', enabled: ENABLED })).toBe('ru');
        expect(detectLanguage({ urlLang: 'en', stored: 'ru', navigatorLanguage: 'ru', enabled: ENABLED })).toBe('en');
        expect(detectLanguage({ urlLang: 'xx', stored: 'ru', enabled: ENABLED })).toBe('xx');
        expect(detectLanguage({ urlLang: ' XX ', enabled: ENABLED })).toBe('xx');
    });

    it('an unusable ?lang= falls through to the saved choice', () => {
        expect(detectLanguage({ urlLang: 'klingon', stored: 'ru', enabled: ENABLED })).toBe('ru');
    });

    it('the saved choice wins over the browser and Telegram language', () => {
        expect(detectLanguage({ stored: 'en', navigatorLanguage: 'ru', enabled: ENABLED })).toBe('en');
        expect(detectLanguage({ stored: 'en', inTelegram: true, telegramLanguage: 'ru', enabled: ENABLED })).toBe('en');
        expect(detectLanguage({ stored: 'de', navigatorLanguage: 'ru', enabled: ENABLED })).toBe('ru'); // a saved language that is gone
    });

    it('inside Telegram its language_code decides, not the browser language', () => {
        expect(detectLanguage({ inTelegram: true, telegramLanguage: 'ru', navigatorLanguage: 'en-US', enabled: ENABLED })).toBe('ru');
        expect(detectLanguage({ inTelegram: true, telegramLanguage: 'en', navigatorLanguage: 'ru-RU', enabled: ENABLED })).toBe('en');
        expect(detectLanguage({ inTelegram: true, telegramLanguage: null, navigatorLanguage: 'ru-RU', enabled: ENABLED })).toBe('en');
        expect(detectLanguage({ inTelegram: true, telegramLanguage: 'de', enabled: ENABLED })).toBe('en');
    });

    it('a new language is found as soon as it is enabled', () => {
        expect(detectLanguage({ navigatorLanguage: 'de-AT', enabled: ['en', 'ru', 'de'] })).toBe('de');
        expect(detectLanguage({ inTelegram: true, telegramLanguage: 'de', enabled: ['en', 'de'] })).toBe('de');
    });
});

describe('telegramLanguageCode', () => {
    const user = (code) => JSON.stringify({ id: 1, first_name: 'A', language_code: code });
    const data = (code) => `query_id=x&user=${encodeURIComponent(user(code))}&hash=abc`;

    it('reads the shell state, Telegram\'s own object, the launch hash and the stored launch params, in that order', () => {
        expect(telegramLanguageCode({ __tg: { user: { language_code: 'ru' } } })).toBe('ru');
        expect(telegramLanguageCode({ Telegram: { WebApp: { initDataUnsafe: { user: { language_code: 'en' } } } } })).toBe('en');
        expect(telegramLanguageCode({ location: { hash: `#tgWebAppData=${encodeURIComponent(data('ru'))}&tgWebAppVersion=7` } })).toBe('ru');
        const stored = JSON.stringify({ tgWebAppData: data('ru') });
        expect(telegramLanguageCode({ location: { hash: '' }, sessionStorage: { getItem: (k) => (k === '__telegram__initParams' ? stored : null) } })).toBe('ru');
    });

    it('is null when there is no user, no code, a malformed string or blocked storage', () => {
        expect(telegramLanguageCode({})).toBe(null);
        expect(telegramLanguageCode({ __tg: { user: {} } })).toBe(null);
        expect(telegramLanguageCode({ __tg: { user: { language_code: '' } } })).toBe(null);
        expect(telegramLanguageCode({ location: { hash: '#tgWebAppData=user%3D%7Bbroken' } })).toBe(null);
        expect(telegramLanguageCode({ location: { hash: '' }, sessionStorage: { getItem: () => { throw new Error('blocked'); } } })).toBe(null);
    });
});

describe('readEnvironment', () => {
    it('asks the page for the URL, the saved choice, the browser language and Telegram', () => {
        const win = {
            location: { search: '?lang=ru&x=1', hash: '' },
            localStorage: { getItem: (k) => (k === 'webrpg.lang' ? 'en' : null) },
            navigator: { language: 'de-DE', userAgent: 'Mozilla' },
        };
        expect(readEnvironment(win)).toEqual({ urlLang: 'ru', stored: 'en', inTelegram: false, telegramLanguage: null, navigatorLanguage: 'de-DE' });
    });

    it('knows Telegram from the launch hash, and reads its language', () => {
        const hash = `#tgWebAppData=${encodeURIComponent('user=' + encodeURIComponent(JSON.stringify({ language_code: 'ru' })))}&tgWebAppVersion=7`;
        const env = readEnvironment({ location: { search: '', hash }, navigator: { language: 'en-US', userAgent: 'x' } });
        expect(env.inTelegram).toBe(true);
        expect(env.telegramLanguage).toBe('ru');
    });

    it('never throws: no window, blocked storage, a missing navigator', () => {
        expect(readEnvironment(null)).toEqual({ urlLang: null, stored: null, inTelegram: false, telegramLanguage: null, navigatorLanguage: null });
        const env = readEnvironment({ location: {}, localStorage: { getItem: () => { throw new Error('blocked'); } } });
        expect(env.stored).toBe(null);
    });
});

describe('saveLanguage', () => {
    it('writes the choice, and says so when storage is blocked', () => {
        const store = {};
        expect(saveLanguage({ localStorage: { setItem: (k, v) => { store[k] = v; } } }, 'ru')).toBe(true);
        expect(store).toEqual({ 'webrpg.lang': 'ru' });
        expect(saveLanguage({ localStorage: { setItem: () => { throw new Error('blocked'); } } }, 'ru')).toBe(false);
        expect(saveLanguage({}, 'ru')).toBe(false);
    });
});
