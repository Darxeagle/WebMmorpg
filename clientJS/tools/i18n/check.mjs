// The i18n check: `npm run i18n:check` (from clientJS) and the unit tests (tests/i18n) run the same function.
//
// Errors (exit code 1):
//   * the table is malformed (no id / en column, duplicate or empty ids, a row longer than the header)
//   * an id that is not dotted lowercase (`window.quest.accept`)
//   * an empty `en` cell
//   * a placeholder `{name}` that differs between languages of one id
//   * a plural family (an id used with tn()) without its forms: English one + other, and, for any language that has started, ALL of its categories
//     (ru: one, few, many, other)
//   * an id used in code (t / tn / tid with a literal id) that is not in the table
//   * a t() / tn() call at module level (the table is not loaded when modules are evaluated)
//   * a language column that src/i18n/languages.js does not list as enabled... (a warning) / an enabled language without a column (an error)
//   * a suspect literal: text a player reads that is not behind an id and carries no `// i18n-ok: why` (see tools/i18n/scan.mjs)
// Warnings: ids in the table that no code uses (an id a computed t() can take must be marked with tid() or it shows up here), text with edge
// whitespace, a column that is not an enabled language.
// Printed: coverage per language (filled cells of all ids).

import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { readTableFile, TABLE_PATH, CLIENT_ROOT } from './table.mjs';
import { scanSource } from './scan.mjs';
import { placeholdersOf, pluralCategoriesOf, PLURAL_CATEGORIES } from '../../src/i18n/format.js';
import { LANGUAGES, DEFAULT_LANGUAGE } from '../../src/i18n/languages.js';

const ID_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

/** Splits `x.few` into { base: 'x', category: 'few' } (category null when the last segment is not a plural category). */
function splitPlural(id) {
    const dot = id.lastIndexOf('.');
    const category = id.slice(dot + 1);
    return dot > 0 && PLURAL_CATEGORIES.includes(category) ? { base: id.slice(0, dot), category } : { base: id, category: null };
}

export function runCheck({ tablePath = TABLE_PATH, srcDir = join(CLIENT_ROOT, 'src'), languages = LANGUAGES, scanCode = true } = {}) {
    const errors = [];
    const warnings = [];
    const table = readTableFile(tablePath);
    for (const p of table.problems) errors.push(`${tablePath}: ${p}`);

    const byId = new Map(table.rows.map((r) => [r.id, r]));
    const rowAt = (row) => `row ${row.line} "${row.id}"`;
    const englishCategories = pluralCategoriesOf(DEFAULT_LANGUAGE);

    // ---- the table itself ----
    for (const row of table.rows) {
        if (!ID_PATTERN.test(row.id)) errors.push(`${rowAt(row)}: an id is dotted lowercase words (window.quest.accept)`);
        // English has no few / many forms: those rows (x.few, x.many) carry only the languages that need them.
        const { category } = splitPlural(row.id);
        const foreignForm = category !== null && !englishCategories.includes(category);
        if ((row.texts.en ?? '').trim() === '' && !foreignForm) errors.push(`${rowAt(row)}: the en cell is empty`);
        for (const lang of table.languages) {
            const text = row.texts[lang];
            if (text && text !== text.trim()) warnings.push(`${rowAt(row)}: the ${lang} text starts or ends with whitespace`);
        }
    }

    // ---- code: ids used ----
    const used = new Set();
    const plurals = new Set(); // bases used with tn()
    let computed = 0;
    if (scanCode) {
        const scan = scanSource(srcDir);
        for (const f of scan.files) {
            for (const call of f.calls) {
                if (call.dynamic) {
                    // A computed id (`t(cond ? tid('a') : tid('b'))`, `t(ID_OF[kind])`) is fine: every id it can take is marked with tid(), and a
                    // marked id that no table row has is an error below, an unmarked one shows as an unused row.
                    if (call.name === 'tid') errors.push(`${f.file}:${call.line}: tid() takes one string literal`);
                    else computed++;
                    continue;
                }
                if (call.name === 'tn') plurals.add(call.arg);
                else used.add(call.arg);
                const known = call.name === 'tn' ? PLURAL_CATEGORIES.some((c) => byId.has(`${call.arg}.${c}`)) : byId.has(call.arg);
                if (!known) errors.push(`${f.file}:${call.line}: ${call.name}('${call.arg}') is not in the table`);
            }
            for (const line of f.moduleLevel) errors.push(`${f.file}:${line}: t() / tn() at module level runs before the table is loaded; call it when the text is built`);
            for (const s of f.suspects) errors.push(`${f.file}:${s.line}: hard-coded text ${JSON.stringify(s.text)} (give it an id, or mark it "// i18n-ok: why")`);
        }
    }
    for (const base of plurals) for (const c of PLURAL_CATEGORIES) used.add(`${base}.${c}`);

    // ---- ids that read as a plural form but belong to no tn() family ----
    if (scanCode) {
        for (const row of table.rows) {
            const { base, category } = splitPlural(row.id);
            if (category !== null && !plurals.has(base)) warnings.push(`${rowAt(row)}: the id ends in ".${category}", which reads as a plural form, but no code calls tn('${base}') (rename it, or read it with tn)`);
        }
    }

    // ---- plural families ----
    for (const base of plurals) {
        for (const lang of table.languages) {
            const needed = pluralCategoriesOf(lang);
            const have = needed.filter((c) => (byId.get(`${base}.${c}`)?.texts[lang] ?? '') !== '');
            if (lang === DEFAULT_LANGUAGE && have.length < needed.length) errors.push(`plural "${base}": en lacks ${needed.filter((c) => !have.includes(c)).join(', ')}`);
            else if (lang !== DEFAULT_LANGUAGE && have.length > 0 && have.length < needed.length) {
                errors.push(`plural "${base}": ${lang} has ${have.join(', ')} but lacks ${needed.filter((c) => !have.includes(c)).join(', ')}`);
            }
        }
    }

    // ---- placeholders ----
    for (const row of table.rows) {
        const { base, category } = splitPlural(row.id);
        // A form English does not have (ru few / many) is compared with English's `other`.
        const ref = row.texts.en || (category !== null ? byId.get(`${base}.other`)?.texts.en ?? '' : '');
        const want = placeholdersOf(ref);
        for (const lang of table.languages) {
            const text = row.texts[lang];
            if (lang === DEFAULT_LANGUAGE || !text) continue;
            const got = placeholdersOf(text);
            if (want.join() !== got.join()) errors.push(`${rowAt(row)}: ${lang} placeholders [${got.join(' ')}] differ from en [${want.join(' ')}]`);
        }
        for (const lang of table.languages) {
            const text = row.texts[lang] ?? '';
            if (/[{}]/.test(text.replace(/\{[A-Za-z_][A-Za-z0-9_]*\}/g, ''))) errors.push(`${rowAt(row)}: stray brace in the ${lang} text (a placeholder is {name})`);
        }
    }

    // ---- unused ids ----
    if (scanCode) {
        for (const row of table.rows) if (!used.has(row.id)) warnings.push(`${rowAt(row)}: no code uses this id`);
    }

    // ---- languages vs config ----
    const enabled = languages.map((l) => l.code);
    for (const code of enabled) if (!table.languages.includes(code)) errors.push(`src/i18n/languages.js enables "${code}" but the table has no "${code}" column`);
    for (const lang of table.languages) if (!enabled.includes(lang)) warnings.push(`the table has a "${lang}" column that src/i18n/languages.js does not enable (players cannot pick it)`);

    // ---- coverage ----
    const total = table.rows.length;
    const coverage = {};
    for (const lang of table.languages) {
        const filled = table.rows.filter((r) => (r.texts[lang] ?? '') !== '').length;
        coverage[lang] = { filled, total, percent: total === 0 ? 0 : Math.round((filled / total) * 1000) / 10 };
    }
    return { errors, warnings, coverage, ids: total, used: used.size, computed, table };
}

export function formatReport(result, { verbose = false } = {}) {
    const lines = [];
    for (const e of result.errors) lines.push(`error: ${e}`);
    const shown = verbose ? result.warnings : result.warnings.slice(0, 15);
    for (const w of shown) lines.push(`warning: ${w}`);
    if (!verbose && result.warnings.length > shown.length) lines.push(`... ${result.warnings.length - shown.length} more warnings (run with --verbose)`);
    lines.push(`${result.ids} ids, ${result.used} used in code (${result.computed} calls take a computed id)`);
    for (const [lang, c] of Object.entries(result.coverage)) lines.push(`coverage ${lang.padEnd(3)} ${String(c.filled).padStart(5)} / ${c.total}  ${c.percent}%`);
    lines.push(`${result.errors.length} errors, ${result.warnings.length} warnings`);
    return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const result = runCheck();
    console.log(formatReport(result, { verbose: process.argv.includes('--verbose') }));
    process.exit(result.errors.length > 0 ? 1 : 0);
}
