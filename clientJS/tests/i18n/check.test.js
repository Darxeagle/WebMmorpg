import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCheck, formatReport } from '../../tools/i18n/check.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EN_RU = [{ code: 'en', name: 'English' }, { code: 'ru', name: 'Русский' }];

const dirs = [];
/** A throw-away table + source tree: `csv` is the table text, `files` is { 'a.js': source }. */
function fixture(csv, files = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'i18n-check-'));
    dirs.push(dir);
    const src = join(dir, 'src');
    mkdirSync(src);
    for (const [name, source] of Object.entries(files)) writeFileSync(join(src, name), source);
    const tablePath = join(dir, 'ui.csv');
    writeFileSync(tablePath, csv);
    return { tablePath, srcDir: src };
}
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const run = (csv, files, languages = EN_RU) => runCheck({ ...fixture(csv, files), languages });
const HEADER = 'id,ru,en,note\n';

describe('the real client', () => {
    it('passes: every id used in code is in the table, no text is hard-coded, every row is used', () => {
        const result = runCheck();
        expect(result.errors).toEqual([]);
        expect(result.warnings).toEqual([]);
        expect(result.ids).toBeGreaterThan(200);
        expect(result.coverage.en.percent).toBeGreaterThan(95); // the rest are Russian-only plural forms
    });

    it('prints a short report with the coverage of every language', () => {
        const report = formatReport(runCheck());
        expect(report).toMatch(/ids, \d+ used in code/);
        expect(report).toMatch(/coverage en/);
        expect(report).toMatch(/coverage ru/);
        expect(report).toMatch(/0 errors, 0 warnings/);
    });
});

describe('what the check refuses', () => {
    const OK_SRC = { 'a.js': "import { t } from './i18n.js';\nexport const x = () => t('a.b');\n" };

    it('a clean fixture is clean', () => {
        const r = run(`${HEADER}a.b,,Hello,\n`, OK_SRC);
        expect(r.errors).toEqual([]);
        expect(r.warnings).toEqual([]);
    });

    it('an id used in code that the table lacks', () => {
        const r = run(`${HEADER}a.c,,Other,\n`, OK_SRC);
        expect(r.errors.join('\n')).toMatch(/t\('a\.b'\) is not in the table/);
        expect(r.warnings.join('\n')).toMatch(/no code uses this id/); // a.c
    });

    it('an id marked with tid() counts as used, and a marked id the table lacks is an error', () => {
        const src = { 'a.js': "export const ROWS = [tid('a.b'), tid('a.missing')];\n" };
        const r = run(`${HEADER}a.b,,Hello,\n`, src);
        expect(r.errors.join('\n')).toMatch(/tid\('a\.missing'\) is not in the table/);
        expect(r.warnings).toEqual([]);
    });

    it('a computed id is allowed (its ids are marked with tid()); tid() itself must be a literal', () => {
        const ok = run(`${HEADER}a.b,,Hello,\na.c,,World,\n`, { 'a.js': "const IDS = [tid('a.b'), tid('a.c')];\nexport const x = (i) => t(IDS[i]);\n" });
        expect(ok.errors).toEqual([]);
        expect(ok.computed).toBe(1);
        const bad = run(`${HEADER}a.b,,Hello,\n`, { 'a.js': "export const x = (id) => tid(id);\n" });
        expect(bad.errors.join('\n')).toMatch(/tid\(\) takes one string literal/);
    });

    it('an empty en cell, a bad id, a repeated id, an unquoted comma', () => {
        expect(run(`${HEADER}a.b,Привет,,\n`, OK_SRC).errors.join('\n')).toMatch(/the en cell is empty/);
        expect(run(`${HEADER}Bad Id,,Hello,\n`, {}).errors.join('\n')).toMatch(/dotted lowercase/);
        expect(run(`${HEADER}nodots,,Hello,\n`, {}).errors.join('\n')).toMatch(/dotted lowercase/);
        expect(run(`${HEADER}a.b,,One,\na.b,,Two,\n`, OK_SRC).errors.join('\n')).toMatch(/already used/);
        expect(run(`${HEADER}a.b,,Hello, world,note\n`, OK_SRC).errors.join('\n')).toMatch(/unquoted comma/);
    });

    it('a placeholder that differs between languages, and a stray brace', () => {
        const r = run(`${HEADER}a.b,Привет {nam},Hello {name},\n`, OK_SRC);
        expect(r.errors.join('\n')).toMatch(/ru placeholders \[nam\] differ from en \[name\]/);
        expect(run(`${HEADER}a.b,,Hello {name,\n`, OK_SRC).errors.join('\n')).toMatch(/stray brace/);
        expect(run(`${HEADER}a.b,Привет {name},Hello {name},\n`, OK_SRC).errors).toEqual([]);
    });

    it('a plural family needs English one + other, and a started Russian family needs all four forms', () => {
        const src = { 'a.js': "export const x = (n) => tn('a.items', n);\n" };
        const noOther = run(`${HEADER}a.items.one,,{count} thing,\n`, src);
        expect(noOther.errors.join('\n')).toMatch(/plural "a\.items": en lacks other/);
        const half = run(`${HEADER}a.items.one,{count} штука,{count} thing,\na.items.few,{count} штуки,,\na.items.other,,{count} things,\n`, src);
        expect(half.errors.join('\n')).toMatch(/plural "a\.items": ru has one, few but lacks many, other/);
        const full = run(`${HEADER}a.items.one,{count} штука,{count} thing,\na.items.few,{count} штуки,,\na.items.many,{count} штук,,\na.items.other,{count} штуки,{count} things,\n`, src);
        expect(full.errors).toEqual([]);
        const notStarted = run(`${HEADER}a.items.one,,{count} thing,\na.items.other,,{count} things,\n`, src);
        expect(notStarted.errors).toEqual([]);
    });

    it('an id that reads as a plural form but no code reads with tn() is a warning', () => {
        const r = run(`${HEADER}a.b.other,,Hello,\n`, { 'a.js': "export const x = () => t('a.b.other');\n" });
        expect(r.warnings.join('\n')).toMatch(/reads as a plural form/);
    });

    it('t() at module level runs before the table is loaded', () => {
        const r = run(`${HEADER}a.b,,Hello,\n`, { 'a.js': "export const LABEL = t('a.b');\n" });
        expect(r.errors.join('\n')).toMatch(/a\.js:1: t\(\) \/ tn\(\) at module level/);
        const fine = run(`${HEADER}a.b,,Hello,\n`, { 'a.js': "export const label = () => t('a.b');\n" });
        expect(fine.errors).toEqual([]);
    });

    it('hard-coded text in the source, and the comment that excuses it', () => {
        const bad = run(`${HEADER}a.b,,Hello,\n`, { 'a.js': "label.setText('Press the button');\nexport const x = () => t('a.b');\n" });
        expect(bad.errors.join('\n')).toMatch(/a\.js:1: hard-coded text "Press the button"/);
        const excused = run(`${HEADER}a.b,,Hello,\n`, { 'a.js': "label.setText('Press the button'); // i18n-ok: a demo\nexport const x = () => t('a.b');\n" });
        expect(excused.errors).toEqual([]);
    });

    it('an enabled language without a column is an error; a column nobody enabled is a warning', () => {
        const three = [...EN_RU, { code: 'de', name: 'Deutsch' }];
        expect(run(`${HEADER}a.b,,Hello,\n`, OK_SRC, three).errors.join('\n')).toMatch(/enables "de" but the table has no "de" column/);
        const r = run('id,ru,en,de,note\na.b,,Hello,Hallo,\n', OK_SRC, EN_RU);
        expect(r.errors).toEqual([]);
        expect(r.warnings.join('\n')).toMatch(/"de" column that src\/i18n\/languages\.js does not enable/);
    });

    it('text with edge whitespace is a warning', () => {
        expect(run(`${HEADER}a.b,," Hello ",\n`, OK_SRC).warnings.join('\n')).toMatch(/starts or ends with whitespace/);
    });

    it('a table without code to scan checks only the table', () => {
        const r = runCheck({ ...fixture(`${HEADER}a.b,,Hello,\n`), languages: EN_RU, scanCode: false });
        expect(r.errors).toEqual([]);
        expect(r.warnings).toEqual([]);
    });
});

describe('a new language is a column and a line in languages.js (the German fixture)', () => {
    const fixtures = join(HERE, 'fixtures');
    const tablePath = join(fixtures, 'ui-de.csv');
    const srcDir = join(fixtures, 'src');
    const withDe = [...EN_RU, { code: 'de', name: 'Deutsch' }];

    it('the fixture passes once German is enabled, with its coverage printed', () => {
        const r = runCheck({ tablePath, srcDir, languages: withDe });
        expect(r.errors).toEqual([]);
        expect(r.coverage.de.filled).toBe(3); // hello, items.one, items.other (only_en is not translated yet)
        expect(r.coverage.en.filled).toBe(4);
        expect(r.coverage.ru.filled).toBe(5);
        expect(formatReport(r)).toMatch(/coverage de/);
    });

    it('with German not enabled the column only draws a warning: players cannot pick it yet', () => {
        const r = runCheck({ tablePath, srcDir, languages: EN_RU });
        expect(r.errors).toEqual([]);
        expect(r.warnings.join('\n')).toMatch(/"de" column/);
    });
});
