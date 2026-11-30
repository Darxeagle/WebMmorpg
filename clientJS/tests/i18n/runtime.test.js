import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { setLocale, t, tn, tid, currentLanguage, languageOptions, switchLanguage, initLocale } from '../../src/i18n/index.js';
import { pseudoText, pluralCategory, pluralCategoriesOf, interpolate, placeholdersOf } from '../../src/i18n/format.js';
import { LANGUAGES } from '../../src/i18n/languages.js';

const TABLES = {
    en: {
        'a.hello': 'Hello {name}',
        'a.plain': 'Plain',
        'a.items.one': '{count} item',
        'a.items.other': '{count} items',
        'only.en': 'English only',
        'only.en_items.one': '{count} thing',
        'only.en_items.other': '{count} things',
    },
    ru: {
        'a.hello': 'Привет, {name}',
        'a.items.one': '{count} предмет',
        'a.items.few': '{count} предмета',
        'a.items.many': '{count} предметов',
        'a.items.other': '{count} предмета',
    },
};

let warn;
beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe('t: placeholders', () => {
    it('fills {name} from the params and keeps a placeholder with no value visible', () => {
        setLocale({ lang: 'en', tables: TABLES });
        expect(t('a.plain')).toBe('Plain');
        expect(t('a.hello', { name: 'Edda' })).toBe('Hello Edda');
        expect(t('a.hello')).toBe('Hello {name}');
        expect(t('a.hello', { name: null })).toBe('Hello {name}');
        expect(t('a.hello', { other: 1 })).toBe('Hello {name}');
    });

    it('fills a zero and an empty string (they are values)', () => {
        setLocale({ lang: 'en', tables: { en: { 'x.y': '[{n}] [{s}]' } } });
        expect(t('x.y', { n: 0, s: '' })).toBe('[0] []');
    });

    it('does not read a placeholder out of a param value, nor an inherited property', () => {
        setLocale({ lang: 'en', tables: TABLES });
        expect(t('a.hello', { name: '{name}' })).toBe('Hello {name}');
        expect(interpolate('{toString} {name}', { name: 'x' })).toBe('{toString} x');
    });

    it('placeholdersOf lists the placeholders sorted and once', () => {
        expect(placeholdersOf('{b} and {a} and {b}')).toEqual(['a', 'b']);
        expect(placeholdersOf('{ not } {1x} {}')).toEqual([]);
    });
});

describe('t: languages and fallback', () => {
    it('reads the current language', () => {
        setLocale({ lang: 'ru', tables: TABLES });
        expect(currentLanguage()).toBe('ru');
        expect(t('a.hello', { name: 'Эдда' })).toBe('Привет, Эдда');
    });

    it('a string the language lacks reads in English, and the miss is not an error', () => {
        setLocale({ lang: 'ru', tables: TABLES });
        expect(t('only.en')).toBe('English only');
        expect(warn).not.toHaveBeenCalled();
    });

    it('an id nobody has reads as the id itself (never an empty button) and logs once per id', () => {
        setLocale({ lang: 'ru', tables: TABLES });
        expect(t('no.such.id')).toBe('no.such.id');
        expect(t('no.such.id')).toBe('no.such.id');
        expect(t('another.one')).toBe('another.one');
        expect(warn).toHaveBeenCalledTimes(2);
        expect(String(warn.mock.calls[0][0])).toContain('no.such.id');
    });

    it('a dev build wraps a missing id in !! so it cannot be overlooked', () => {
        setLocale({ lang: 'en', tables: TABLES, markMissing: true });
        expect(t('no.such.id')).toBe('!!no.such.id!!');
        expect(t('a.plain')).toBe('Plain');
    });

    it('tid hands the id back unchanged', () => {
        expect(tid('hint.hp_low')).toBe('hint.hp_low');
    });

    it('an empty table is English-less but never throws', () => {
        setLocale({});
        expect(t('x.y')).toBe('x.y');
        expect(currentLanguage()).toBe('en');
    });
});

describe('tn: plurals', () => {
    it('English: one and other, {count} filled in', () => {
        setLocale({ lang: 'en', tables: TABLES });
        expect(tn('a.items', 1)).toBe('1 item');
        expect(tn('a.items', 0)).toBe('0 items');
        expect(tn('a.items', 2)).toBe('2 items');
        expect(tn('a.items', 1.5)).toBe('1.5 items');
    });

    it('Russian: one, few, many and other follow Intl.PluralRules', () => {
        setLocale({ lang: 'ru', tables: TABLES });
        const cases = [[0, 'предметов'], [1, 'предмет'], [2, 'предмета'], [4, 'предмета'], [5, 'предметов'], [11, 'предметов'], [12, 'предметов'], [14, 'предметов'],
            [21, 'предмет'], [22, 'предмета'], [25, 'предметов'], [101, 'предмет'], [111, 'предметов'], [112, 'предметов']];
        for (const [n, word] of cases) expect(tn('a.items', n), String(n)).toBe(`${n} ${word}`);
        expect(tn('a.items', 1.5)).toBe('1.5 предмета');
    });

    it('a family the language has not started reads in English, picked by the English rules', () => {
        setLocale({ lang: 'ru', tables: TABLES });
        expect(tn('only.en_items', 1)).toBe('1 thing');
        expect(tn('only.en_items', 5)).toBe('5 things');
    });

    it('a count that is not a number reads as "other"; a count in params overrides the shown number', () => {
        setLocale({ lang: 'en', tables: TABLES });
        expect(tn('a.items', 'many')).toBe('many items');
        expect(tn('a.items', 1000, { count: '1,000' })).toBe('1,000 items');
    });

    it('a family nobody has is shown as its id with the category', () => {
        setLocale({ lang: 'en', tables: TABLES });
        expect(tn('no.family', 3)).toBe('no.family.other');
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it('the categories each language needs', () => {
        expect(pluralCategoriesOf('en')).toEqual(['one', 'other']);
        expect(pluralCategoriesOf('ru')).toEqual(['one', 'few', 'many', 'other']);
        expect(pluralCategory('xx', 1)).toBe('one'); // the pseudo-language plurals like English
    });
});

describe('the pseudo-language xx', () => {
    it('shows every English string in brackets, accented and longer, with placeholders intact', () => {
        const text = pseudoText('Hello {name}!');
        expect(text.startsWith('[') && text.endsWith(']')).toBe(true);
        expect(text).toContain('{name}');
        expect(text).toContain('~');
        expect(text).not.toContain('Hello');
        expect(text.length).toBeGreaterThan('Hello {name}!'.length + 2);
    });

    it('keeps line breaks and turns an empty text into brackets', () => {
        expect(pseudoText('a\nb')).toContain('\n');
        expect(pseudoText('')).toBe('[]');
    });

    it('is computed from English whatever the table says in other languages, and plural families work', () => {
        setLocale({ lang: 'xx', tables: TABLES });
        expect(t('a.hello', { name: 'Edda' })).toMatch(/^\[.*Edda.*\]$/);
        expect(t('a.hello', { name: 'Edda' })).not.toContain('Привет');
        expect(tn('a.items', 2)).toMatch(/^\[.*2.*\]$/);
        expect(t('only.en')).toMatch(/^\[.*\]$/);
    });

    it('every string of the real table comes out bracketed', async () => {
        const { LOCALE_TABLES } = await import('../helpers/locale.js');
        setLocale({ lang: 'xx', tables: LOCALE_TABLES });
        for (const id of Object.keys(LOCALE_TABLES.en)) {
            const shown = id.match(/\.(one|few|many|other)$/) ? tn(id.replace(/\.(one|few|many|other)$/, ''), id.endsWith('.one') ? 1 : 2) : t(id);
            expect(/^\[[\s\S]*\]$/.test(shown), id).toBe(true);
        }
    });
});

describe('the language control', () => {
    const makeWin = (href = 'http://x.test/play/') => {
        const store = new Map();
        return {
            store,
            localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
            location: { href, reload: vi.fn(), replace: vi.fn() },
        };
    };

    it('lists the enabled languages with their own names and flags the current one', () => {
        setLocale({ lang: 'ru', tables: TABLES });
        expect(languageOptions()).toEqual([{ code: 'en', name: 'English', current: false }, { code: 'ru', name: 'Русский', current: true }]);
        expect(LANGUAGES.map((l) => l.code)).toEqual(['en', 'ru']);
    });

    it('saves the choice and reloads the page', () => {
        setLocale({ lang: 'en', tables: TABLES });
        const win = makeWin();
        expect(switchLanguage('ru', win)).toBe(true);
        expect(win.store.get('webrpg.lang')).toBe('ru');
        expect(win.location.reload).toHaveBeenCalledTimes(1);
    });

    it('drops a ?lang= from the address (it would win over the choice)', () => {
        setLocale({ lang: 'en', tables: TABLES });
        const win = makeWin('http://x.test/play/?server=a&lang=en#x');
        expect(switchLanguage('ru', win)).toBe(true);
        expect(win.location.replace).toHaveBeenCalledWith('http://x.test/play/?server=a#x');
        expect(win.location.reload).not.toHaveBeenCalled();
    });

    it('does nothing for the current language or one that is not enabled', () => {
        setLocale({ lang: 'en', tables: TABLES });
        const win = makeWin();
        expect(switchLanguage('en', win)).toBe(false);
        expect(switchLanguage('de', win)).toBe(false);
        expect(switchLanguage('xx', win)).toBe(false);
        expect(win.location.reload).not.toHaveBeenCalled();
        expect(win.store.size).toBe(0);
    });
});

describe('initLocale', () => {
    const loaders = {
        en: vi.fn(async () => ({ default: TABLES.en })),
        ru: vi.fn(async () => ({ default: TABLES.ru })),
    };
    const win = (search = '', extra = {}) => ({
        location: { search, hash: '', href: `http://x.test/${search}` },
        navigator: { language: 'en-US', userAgent: 'x' },
        localStorage: { getItem: () => null },
        document: { documentElement: { lang: '' } },
        ...extra,
    });
    beforeEach(() => { loaders.en.mockClear(); loaders.ru.mockClear(); });

    it('starts in English by default and loads only English', async () => {
        const w = win();
        expect(await initLocale({ win: w, loaders })).toBe('en');
        expect(t('a.hello', { name: 'x' })).toBe('Hello x');
        expect(loaders.ru).not.toHaveBeenCalled();
        expect(w.document.documentElement.lang).toBe('en');
    });

    it('?lang=ru loads Russian and English (the fallback) and tags the page', async () => {
        const w = win('?lang=ru');
        expect(await initLocale({ win: w, loaders })).toBe('ru');
        expect(t('a.hello', { name: 'x' })).toBe('Привет, x');
        expect(t('only.en')).toBe('English only');
        expect(w.document.documentElement.lang).toBe('ru');
    });

    it('?lang=xx is the pseudo-language and loads no table of its own; the page stays tagged "en"', async () => {
        const w = win('?lang=xx');
        expect(await initLocale({ win: w, loaders })).toBe('xx');
        expect(t('a.plain')).toMatch(/^\[.*\]$/);
        expect(loaders.ru).not.toHaveBeenCalled();
        expect(w.document.documentElement.lang).toBe('en');
    });

    it('the browser language picks Russian outside Telegram', async () => {
        expect(await initLocale({ win: win('', { navigator: { language: 'ru-RU', userAgent: 'x' } }), loaders })).toBe('ru');
    });

    it('a table that cannot be loaded falls back to the id, with a warning, and the game still starts', async () => {
        const broken = { en: async () => { throw new Error('offline'); } };
        expect(await initLocale({ win: win(), loaders: broken })).toBe('en');
        expect(t('a.plain')).toBe('a.plain');
        expect(warn).toHaveBeenCalled();
    });

    it('waits for the Telegram shell only when Telegram launched the page and its launch data has no language yet', async () => {
        const inTg = win('', { location: { search: '', hash: '#tgWebAppPlatform=android', href: 'http://x.test/' } });
        let release;
        const ready = new Promise((r) => { release = r; });
        const pending = initLocale({ win: inTg, loaders, shell: { ready } });
        inTg.__tg = { inTelegram: true, user: { language_code: 'ru' } };
        release();
        expect(await pending).toBe('ru');

        const withData = win('', { location: { search: '', hash: `#tgWebAppData=${encodeURIComponent('user=' + JSON.stringify({ language_code: 'ru' }))}`, href: 'http://x.test/' } });
        const never = new Promise(() => {});
        expect(await initLocale({ win: withData, loaders, shell: { ready: never } })).toBe('ru'); // the launch string has it: no waiting
    });
});
