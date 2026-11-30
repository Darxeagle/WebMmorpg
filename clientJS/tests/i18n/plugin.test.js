import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { i18nPlugin } from '../../tools/i18n/esbuildPlugin.mjs';
import { loadTables } from '../../tools/i18n/table.mjs';
import { setLocale, t, tn, initLocale } from '../../src/i18n/index.js';
import { detectLanguage } from '../../src/i18n/detect.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DE_TABLE = join(HERE, 'fixtures', 'ui-de.csv');
const EN_RU = [{ code: 'en', name: 'English' }, { code: 'ru', name: 'Русский' }];
const WITH_DE = [...EN_RU, { code: 'de', name: 'Deutsch' }];

/** Bundles `entry` (source text) with the plugin; resolves to the text of every output file. */
async function bundle(entry, options) {
    const result = await build({
        stdin: { contents: entry, resolveDir: HERE, loader: 'js' },
        bundle: true,
        write: false,
        format: 'esm',
        splitting: true,
        outdir: 'out',
        charset: 'utf8',
        logLevel: 'silent',
        plugins: [i18nPlugin(options)],
    });
    return result.outputFiles.map((f) => f.text).join('\n/*--- file ---*/\n');
}

describe('the esbuild plugin: locales/ui.csv becomes one table per language', () => {
    it('the loaders list the languages that are both a column and enabled, each a chunk of its own', async () => {
        const out = await bundle("import loaders from 'locales:loaders'; console.log(loaders);", { languages: EN_RU });
        expect(out).toMatch(/"en": \(\) => import\(/);
        expect(out).toMatch(/"ru": \(\) => import\(/);
        expect(out).not.toMatch(/"de"/);
        expect(out).toContain('Журнал'); // the Russian table travels in the bundle
    });

    it('a language enabled in the config and present as a column gets its loader: only a column and a line are needed', async () => {
        const out = await bundle("import loaders from 'locales:loaders'; console.log(loaders);", { tablePath: DE_TABLE, languages: WITH_DE });
        expect(out).toMatch(/"de": \(\) => import\(/);
        expect(out).toContain('Hallo {name}');
        expect(out).toContain('Hello {name}');
    });

    it('a column nobody enabled gets no loader', async () => {
        const out = await bundle("import loaders from 'locales:loaders'; console.log(loaders);", { tablePath: DE_TABLE, languages: EN_RU });
        expect(out).not.toMatch(/"de": \(\) => import\(/);
        expect(out).not.toContain('Hallo');
    });

    it('an empty cell is left out of the table (the runtime falls back to English)', async () => {
        const out = await bundle("import de from 'locales:de'; console.log(de);", { tablePath: DE_TABLE, languages: WITH_DE });
        expect(out).toContain('demo.hello');
        expect(out).not.toContain('demo.only_en');
    });

    it('a broken table fails the build with the reason, and so does a language with no column', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'i18n-plugin-'));
        try {
            const bad = join(dir, 'bad.csv');
            writeFileSync(bad, 'id,ru\na.b,x\n');
            await expect(bundle("import l from 'locales:loaders'; console.log(l);", { tablePath: bad })).rejects.toThrow(/no "en" column/);
            await expect(bundle("import x from 'locales:fr'; console.log(x);", { languages: EN_RU })).rejects.toThrow(/no "fr" column/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('German, from the fixture: a column and a line, no code', () => {
    const tables = loadTables(DE_TABLE);

    it('reads German, falls back to English where German has nothing, and keeps German plurals (one / other)', () => {
        setLocale({ lang: 'de', tables });
        expect(t('demo.hello', { name: 'Edda' })).toBe('Hallo Edda');
        expect(t('demo.only_en')).toBe('English only');
        expect(tn('demo.items', 1)).toBe('1 Ding');
        expect(tn('demo.items', 2)).toBe('2 Dinge');
        expect(tn('demo.items', 5)).toBe('5 Dinge');
    });

    it('Russian in the same table still has its four forms', () => {
        setLocale({ lang: 'ru', tables });
        expect([1, 2, 5, 21].map((n) => tn('demo.items', n))).toEqual(['1 штука', '2 штуки', '5 штук', '21 штука']);
    });

    it('is picked from a German browser or Telegram language once enabled, and from ?lang=de', async () => {
        const enabled = ['en', 'ru', 'de'];
        expect(detectLanguage({ navigatorLanguage: 'de-DE', enabled })).toBe('de');
        expect(detectLanguage({ inTelegram: true, telegramLanguage: 'de', enabled })).toBe('de');
        const loaders = { en: async () => ({ default: tables.en }), ru: async () => ({ default: tables.ru }), de: async () => ({ default: tables.de }) };
        const win = { location: { search: '?lang=de', hash: '' }, navigator: { language: 'en-US' }, document: { documentElement: {} }, localStorage: { getItem: () => null } };
        expect(await initLocale({ win, loaders, languages: WITH_DE })).toBe('de');
        expect(t('demo.hello', { name: 'x' })).toBe('Hallo x');
        expect(win.document.documentElement.lang).toBe('de');
    });
});
