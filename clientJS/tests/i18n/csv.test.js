import { describe, it, expect } from 'vitest';
import { parseCsv, writeCsv } from '../../tools/i18n/csv.mjs';

describe('csv reader', () => {
    it('reads rows and cells', () => {
        expect(parseCsv('a,b,c\n1,2,3\n')).toEqual([['a', 'b', 'c'], ['1', '2', '3']]);
    });

    it('takes CRLF, a lone CR, a missing last newline and a UTF-8 BOM (what Excel and Google Sheets write)', () => {
        expect(parseCsv('﻿a,b\r\n1,2\r\n')).toEqual([['a', 'b'], ['1', '2']]);
        expect(parseCsv('a,b\r1,2')).toEqual([['a', 'b'], ['1', '2']]);
    });

    it('reads quoted cells with commas, doubled quotes and line breaks inside', () => {
        expect(parseCsv('id,en\nx,"Hello, ""world"""\ny,"two\nlines"\n')).toEqual([['id', 'en'], ['x', 'Hello, "world"'], ['y', 'two\nlines']]);
    });

    it('skips blank lines but keeps an empty quoted cell and empty cells', () => {
        expect(parseCsv('a,b\n\n1,\n,\n')).toEqual([['a', 'b'], ['1', ''], ['', '']]);
        expect(parseCsv('a\n""\n')).toEqual([['a'], ['']]);
    });

    it('throws on a quote that is never closed', () => {
        expect(() => parseCsv('a,"b\nc')).toThrow(/never closed/);
    });

    it('reads Cyrillic as it is', () => {
        expect(parseCsv('id,ru\nx,Привет\n')[1]).toEqual(['x', 'Привет']);
    });
});

describe('csv writer', () => {
    it('quotes a cell only when it has to, and ends with a newline', () => {
        expect(writeCsv([['a', 'b c'], ['x,y', 'say "hi"'], ['two\nlines', '']])).toBe('a,b c\n"x,y","say ""hi"""\n"two\nlines",\n');
    });

    it('quotes a cell with edge whitespace so a spreadsheet keeps it', () => {
        expect(writeCsv([[' lead', 'trail ']])).toBe('" lead","trail "\n');
    });

    it('is the inverse of the reader', () => {
        const rows = [['id', 'ru', 'en', 'note'], ['a.b', 'Привет, "мир"', 'Hello,\nworld', ''], ['c.d', '', ' padded ', 'x']];
        expect(parseCsv(writeCsv(rows))).toEqual(rows);
    });
});
