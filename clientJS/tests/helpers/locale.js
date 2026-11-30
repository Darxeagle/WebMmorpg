// The language tables of the real locales/ui.csv for tests, and a switch for a test that checks another language.

import { loadTables } from '../../tools/i18n/table.mjs';
import { setLocale } from '../../src/i18n/index.js';

/** { en: { id: text }, ru: { id: text } }: what boot.js gets from the build, read straight from the CSV. */
export const LOCALE_TABLES = loadTables();

/** Installs `lang` ('en', 'ru', or the pseudo-language 'xx') for the rest of the test; tests/setup/i18n.js puts English back before the next one. */
export function useLanguage(lang) {
    setLocale({ lang, tables: LOCALE_TABLES, markMissing: true });
}
