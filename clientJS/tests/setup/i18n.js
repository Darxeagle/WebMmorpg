// Runs before every test file (vitest.config.js `setupFiles`): the client's texts are in locales/ui.csv and are normally installed by boot.js, so a
// test that builds a window or reads a text line needs the English table in place. Every test starts in English with a missing id shown as "!!id!!".
// A test that wants another language calls `useLanguage('ru')` from tests/helpers/locale.js (the next test is back in English).

import { beforeEach } from 'vitest';
import { setLocale } from '../../src/i18n/index.js';
import { LOCALE_TABLES } from '../helpers/locale.js';

beforeEach(() => {
    setLocale({ lang: 'en', tables: LOCALE_TABLES, markMissing: true });
});
