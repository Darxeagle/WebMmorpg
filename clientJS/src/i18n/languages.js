// The languages of the client: ONE small config entry. A new language is a new column in locales/ui.csv plus one line here
// (tools/i18n/check.mjs fails when the two disagree). `name` is the language's own name (an endonym, shown in the language control
// in that language, so it is never translated).

/** The language every missing string falls back to (the `en` column is always complete). */
export const DEFAULT_LANGUAGE = 'en';

/** The QA pseudo-language: every English string in brackets, accented and longer. Not a table column, never offered to players. */
export const PSEUDO_LANGUAGE = 'xx';

/** The languages players can pick, in the order the control lists them. */
export const LANGUAGES = Object.freeze([
    Object.freeze({ code: 'en', name: 'English' }),
    Object.freeze({ code: 'ru', name: 'Русский' }),
]);

/** The key of the player's saved choice in localStorage. */
export const STORAGE_KEY = 'webrpg.lang';
