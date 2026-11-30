// The localization runtime: every string a player reads goes through `t(id, params)` or `tn(id, count, params)`; the texts live in
// locales/ui.csv (id, ru, en, note, later more columns), which the build turns into one small table per language (tools/i18n/esbuildPlugin.mjs,
// reached through i18n/loaders.js). Only the current language and English are loaded.
//
//   t('window.quest.accept')                          the text of an id
//   t('quest.report_to', { name: npc.name })          `{name}` placeholders
//   tn('inventory.items', 3)                          plural: ids `inventory.items.one` / `.few` / `.many` / `.other` (the categories of the
//                                                     language's Intl.PluralRules; `{count}` is filled in by tn)
//   tid('hint.low_hp')                                marks an id that is stored in data and passed to t() later (the check counts it as used)
//
// A string missing in the current language falls back to English, then to the id itself (never an empty button); the first miss of an id logs once,
// and in a dev build (`markMissing`) the shown id is wrapped in "!!" so it cannot be overlooked. Call t() when a widget is BUILT or its text is set,
// never at module level (the tables arrive before the first screen is built, not before the modules are evaluated); a language change reloads the page.

import { DEFAULT_LANGUAGE, PSEUDO_LANGUAGE, LANGUAGES } from './languages.js';
import { interpolate, pluralCategory, pseudoTable } from './format.js';
import { detectLanguage, readEnvironment, telegramLanguageCode, saveLanguage } from './detect.js';

let current = { lang: DEFAULT_LANGUAGE, table: {}, en: {}, markMissing: false, win: null, languages: LANGUAGES };
const warned = new Set();

/** Installs the tables of a language (tests, and `initLocale` once the tables are loaded). `tables` = { en: {id: text}, [lang]: {id: text} }. */
export function setLocale({ lang = DEFAULT_LANGUAGE, tables = {}, markMissing = false, win = null, languages = LANGUAGES } = {}) {
    const en = tables[DEFAULT_LANGUAGE] || {};
    const table = lang === PSEUDO_LANGUAGE ? pseudoTable(en) : lang === DEFAULT_LANGUAGE ? en : tables[lang] || {};
    current = { lang, table, en, markMissing, win, languages };
    warned.clear();
}

function missing(id) {
    if (!warned.has(id)) {
        warned.add(id);
        console.warn(`[i18n] no string for id "${id}" (not in ${current.lang} and not in ${DEFAULT_LANGUAGE})`);
    }
    return current.markMissing ? `!!${id}!!` : id;
}

/** The text of `id` in the current language (falls back to English, then to the id), with `{name}` placeholders filled from `params`. */
export function t(id, params) {
    const raw = current.table[id] ?? current.en[id];
    return raw === undefined ? missing(id) : interpolate(raw, params);
}

/** The plural form of `id` for `count`; `{count}` is available to the text (a `count` in `params` overrides it, for a formatted number). */
export function tn(id, count, params) {
    const withCount = { count: String(count), ...params };
    const tryTable = (table, lang) => table[`${id}.${pluralCategory(lang, count)}`] ?? table[`${id}.other`];
    // The current language's own forms first (only when it has some); otherwise English's, picked by English's rules.
    const raw = tryTable(current.table, current.lang) ?? tryTable(current.en, DEFAULT_LANGUAGE);
    return raw === undefined ? missing(`${id}.${pluralCategory(current.lang, count)}`) : interpolate(raw, withCount);
}

/** Marks an id kept in data (a catalog entry) that is passed to t() later: returns it unchanged, and the i18n check counts it as used. */
export function tid(id) {
    return id;
}

export function currentLanguage() {
    return current.lang;
}

/** `text` in capitals by the rules of the current language (a section header's case is decided by the code, not by a table cell). */
export function capitals(text) {
    const str = String(text ?? '');
    try {
        return str.toLocaleUpperCase(current.lang);
    } catch {
        return str.toUpperCase(); // a tag the engine does not know
    }
}

/** The languages a player can pick, with the current one flagged: [{ code, name, current }]. */
export function languageOptions() {
    return current.languages.map((l) => ({ code: l.code, name: l.name, current: l.code === current.lang }));
}

/**
 * Saves the player's choice and restarts the page in it (every screen is built once with its texts, so a restart is the whole language change).
 * A `?lang=` in the URL would win over the choice: it is dropped. Does nothing for a language that is not enabled or already current.
 */
export function switchLanguage(code, win = current.win || globalThis.window) {
    if (!current.languages.some((l) => l.code === code) || code === current.lang || !win) return false;
    saveLanguage(win, code);
    try {
        const url = new URL(win.location.href);
        if (url.searchParams.has('lang')) {
            url.searchParams.delete('lang');
            win.location.replace(url.href);
            return true;
        }
    } catch { /* no usable URL: a plain reload */ }
    win.location.reload();
    return true;
}

async function loadTable(loaders, code) {
    try {
        const mod = await loaders[code]();
        return mod && mod.default ? mod.default : {};
    } catch (e) {
        console.warn(`[i18n] could not load the ${code} table`, e);
        return {};
    }
}

/**
 * Picks the language (detect.js) and loads its table plus English. Resolves to the language code. `loaders` = { en: () => import(...), ru: ... } from
 * i18n/loaders.js. `shell` (telegram/shell.js) is waited on only when Telegram launched the page but its launch data has no language yet.
 */
export async function initLocale({ win = globalThis.window, loaders, shell = null, markMissing = false, languages = LANGUAGES } = {}) {
    const env = readEnvironment(win);
    if (env.inTelegram && env.telegramLanguage === null && shell && shell.ready) {
        await shell.ready; // the Telegram script fills in the user
        env.telegramLanguage = telegramLanguageCode(win);
    }
    const lang = detectLanguage({ ...env, enabled: languages.map((l) => l.code).filter((code) => typeof loaders[code] === 'function') });
    const tables = { [DEFAULT_LANGUAGE]: await loadTable(loaders, DEFAULT_LANGUAGE) };
    if (lang !== DEFAULT_LANGUAGE && lang !== PSEUDO_LANGUAGE) tables[lang] = await loadTable(loaders, lang);
    setLocale({ lang, tables, markMissing, win, languages });
    try { win.document.documentElement.lang = lang === PSEUDO_LANGUAGE ? DEFAULT_LANGUAGE : lang; } catch { /* no document */ }
    return lang;
}
