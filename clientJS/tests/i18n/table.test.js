import { describe, it, expect } from 'vitest';
import { parseTable, buildTables, loadTables, readTableFile, TABLE_PATH } from '../../tools/i18n/table.mjs';

const CSV = 'id,ru,en,note\nhud.level,Ур. {level},Lvl {level},the level on the plate\nhud.more,,More,\n';

describe('string table', () => {
    it('reads columns by NAME: the languages are every column except id and note', () => {
        const t = parseTable(CSV);
        expect(t.problems).toEqual([]);
        expect(t.languages).toEqual(['ru', 'en']);
        expect(t.rows.map((r) => r.id)).toEqual(['hud.level', 'hud.more']);
        expect(t.rows[0]).toMatchObject({ note: 'the level on the plate', texts: { ru: 'Ур. {level}', en: 'Lvl {level}' } });
    });

    it('does not care about the column order', () => {
        const t = parseTable('note,en,id,ru\nn,Hello,a.b,Привет\n');
        expect(t.rows[0].texts).toEqual({ en: 'Hello', ru: 'Привет' });
        expect(t.rows[0].id).toBe('a.b');
    });

    it('builds one table per language and leaves an empty cell out (the runtime then falls back to English)', () => {
        const tables = buildTables(parseTable(CSV));
        expect(tables.en).toEqual({ 'hud.level': 'Lvl {level}', 'hud.more': 'More' });
        expect(tables.ru).toEqual({ 'hud.level': 'Ур. {level}' });
        expect(buildTables(parseTable(CSV), ['ru'])).toEqual({ ru: { 'hud.level': 'Ур. {level}' } });
    });

    it('reports structural problems', () => {
        expect(parseTable('id,ru\na.b,x\n').problems.join()).toMatch(/no "en" column/);
        expect(parseTable('ru,en\nx,y\n').problems.join()).toMatch(/no "id" column/);
        expect(parseTable('id,en,en\na.b,x,y\n').problems.join()).toMatch(/"en" twice/);
        expect(parseTable('id,en\na.b,x\na.b,y\n').problems.join()).toMatch(/already used/);
        expect(parseTable('id,en\n,x\n').problems.join()).toMatch(/empty id/);
        expect(parseTable('id,en\na.b,x,oops\n').problems.join()).toMatch(/unquoted comma/);
        expect(parseTable('').problems.join()).toMatch(/empty/);
        expect(parseTable('id,en\na,"x\n').problems.length).toBeGreaterThan(0);
    });

    it('ignores a row of empty cells (a spreadsheet\'s spare rows)', () => {
        const t = parseTable('id,en\na.b,x\n,\n,\n');
        expect(t.problems).toEqual([]);
        expect(t.rows).toHaveLength(1);
    });

    it('turns CRLF inside a cell into LF', () => {
        expect(parseTable('id,en\na.b,"one\r\ntwo"\n').rows[0].texts.en).toBe('one\ntwo');
    });

    it('the real file reads without problems and has both shipped languages', () => {
        const t = readTableFile(TABLE_PATH);
        expect(t.problems).toEqual([]);
        expect(t.languages).toEqual(expect.arrayContaining(['ru', 'en']));
        expect(Object.keys(loadTables().en).length).toBeGreaterThan(200);
    });
});
