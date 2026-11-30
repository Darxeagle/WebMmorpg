// The string table: locales/ui.csv read by column NAME (header row `id,ru,en,note`, a new language is a new column), turned into one
// { id: text } object per language. Shared by the esbuild plugin (dev server and production build), the i18n check and the tests.
//
// Columns: `id` (dotted lowercase), `note` (for translators: where the string shows, what a placeholder means; never shipped), every other
// column is a language. A language cell that is empty means "not translated yet": the id is left out of that language's table and the
// runtime falls back to English.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv } from './csv.mjs';

export const CLIENT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const TABLE_PATH = join(CLIENT_ROOT, 'locales', 'ui.csv');
export const ID_COLUMN = 'id';
export const NOTE_COLUMN = 'note';

/**
 * Reads CSV text into { columns, languages, rows, problems }.
 *   rows      [{ id, note, texts: { lang: string }, line }]   (`line` = the row's number among the CSV rows, header = 1)
 *   problems  structural faults a build must not ignore: no id / en column, duplicate columns, a row longer than the header, an empty or repeated id
 */
export function parseTable(text) {
    const problems = [];
    let csv;
    try {
        csv = parseCsv(text);
    } catch (e) {
        return { columns: [], languages: [], rows: [], problems: [e.message] };
    }
    if (csv.length === 0) return { columns: [], languages: [], rows: [], problems: ['the table is empty (no header row)'] };
    const columns = csv[0].map((c) => c.trim());
    const languages = columns.filter((c) => c !== ID_COLUMN && c !== NOTE_COLUMN && c !== '');
    if (!columns.includes(ID_COLUMN)) problems.push(`the header has no "${ID_COLUMN}" column`);
    if (!columns.includes('en')) problems.push('the header has no "en" column');
    const seenColumns = new Set();
    for (const c of columns) {
        if (c === '') problems.push('the header has an unnamed column');
        else if (seenColumns.has(c)) problems.push(`the header names the column "${c}" twice`);
        seenColumns.add(c);
    }
    const rows = [];
    const seenIds = new Set();
    for (let r = 1; r < csv.length; r++) {
        const cells = csv[r];
        const line = r + 1;
        if (cells.length > columns.length && cells.slice(columns.length).some((c) => c.trim() !== '')) {
            problems.push(`row ${line}: ${cells.length} cells but the header has ${columns.length} (an unquoted comma in a text?)`);
            continue;
        }
        const cell = (name) => {
            const at = columns.indexOf(name);
            return at < 0 || at >= cells.length ? '' : cells[at].replace(/\r\n?/g, '\n');
        };
        const id = cell(ID_COLUMN).trim();
        if (cells.every((c) => c.trim() === '')) continue; // a row of empty cells (a spreadsheet's spare rows)
        if (id === '') { problems.push(`row ${line}: empty id`); continue; }
        if (seenIds.has(id)) problems.push(`row ${line}: the id "${id}" is already used above`);
        seenIds.add(id);
        const texts = {};
        for (const lang of languages) texts[lang] = cell(lang);
        rows.push({ id, note: cell(NOTE_COLUMN), texts, line });
    }
    return { columns, languages, rows, problems };
}

/** { lang: { id: text } } for the wanted languages (default: every language column); empty cells are left out. */
export function buildTables(table, wanted = table.languages) {
    const out = {};
    for (const lang of wanted) {
        const map = {};
        for (const row of table.rows) {
            const text = row.texts[lang];
            if (text !== undefined && text !== '') map[row.id] = text;
        }
        out[lang] = map;
    }
    return out;
}

export function readTableFile(path = TABLE_PATH) {
    return parseTable(readFileSync(path, 'utf8'));
}

/** The tables of the real file, throwing on a structural problem (what the build and the test setup want). */
export function loadTables(path = TABLE_PATH, wanted) {
    const table = readTableFile(path);
    if (table.problems.length > 0) throw new Error(`${path}: ${table.problems.join('; ')}`);
    return buildTables(table, wanted);
}
