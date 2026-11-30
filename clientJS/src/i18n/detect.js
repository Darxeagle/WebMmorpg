// Which language the client starts in. Pure functions over what the page can tell (plus `readEnvironment`, the one place that asks the page).
//
// Order, first hit wins:
//   1. `?lang=xx` in the URL (tests, QA, screenshots; `xx` is the pseudo-language)
//   2. the player's saved choice (localStorage `webrpg.lang`, written by the language control)
//   3. inside Telegram: the user's `language_code` (initDataUnsafe.user.language_code); outside: `navigator.language`
//   4. English
// A code counts only when it names an enabled language (languages.js): `ru-RU` gives `ru`, `de` gives English until German is enabled.

import { DEFAULT_LANGUAGE, PSEUDO_LANGUAGE, LANGUAGES, STORAGE_KEY } from './languages.js';
import { detectLaunch } from '../telegram/shell.js';

/** `ru-RU` -> `ru` when `ru` is enabled, else null. */
export function matchLanguage(code, enabled) {
    const primary = String(code ?? '').trim().toLowerCase().split(/[-_]/)[0];
    return primary !== '' && enabled.includes(primary) ? primary : null;
}

/**
 * @param {{urlLang?: string|null, stored?: string|null, inTelegram?: boolean, telegramLanguage?: string|null, navigatorLanguage?: string|null, enabled?: string[]}} o
 * @returns {string} a language code: an enabled one, or the pseudo-language when the URL asks for it
 */
export function detectLanguage({ urlLang = null, stored = null, inTelegram = false, telegramLanguage = null, navigatorLanguage = null, enabled = LANGUAGES.map((l) => l.code) } = {}) {
    if (String(urlLang ?? '').trim().toLowerCase() === PSEUDO_LANGUAGE) return PSEUDO_LANGUAGE;
    const fromUrl = matchLanguage(urlLang, enabled);
    if (fromUrl) return fromUrl;
    const fromStore = matchLanguage(stored, enabled);
    if (fromStore) return fromStore;
    const fromHost = matchLanguage(inTelegram ? telegramLanguage : navigatorLanguage, enabled);
    return fromHost || DEFAULT_LANGUAGE;
}

/** The `language_code` of the Telegram user, read from whichever place has it (the shell's state, Telegram's own object, the launch hash, the stored launch params); null when none. */
export function telegramLanguageCode(win) {
    const fromUser = (u) => (u && typeof u === 'object' && typeof u.language_code === 'string' && u.language_code !== '' ? u.language_code : null);
    const fromData = (data) => {
        try {
            const raw = new URLSearchParams(String(data || '')).get('user');
            return raw ? fromUser(JSON.parse(raw)) : null;
        } catch {
            return null;
        }
    };
    try {
        const direct = fromUser(win.__tg && win.__tg.user) || fromUser(win.Telegram && win.Telegram.WebApp && win.Telegram.WebApp.initDataUnsafe && win.Telegram.WebApp.initDataUnsafe.user);
        if (direct) return direct;
        const hash = new URLSearchParams(String((win.location && win.location.hash) || '').replace(/^#/, ''));
        const fromHash = fromData(hash.get('tgWebAppData'));
        if (fromHash) return fromHash;
        const stored = win.sessionStorage && win.sessionStorage.getItem('__telegram__initParams');
        if (stored) return fromData(JSON.parse(stored).tgWebAppData);
    } catch { /* blocked storage or a malformed launch string: no language from Telegram */ }
    return null;
}

/** Everything `detectLanguage` needs, asked from the page. Never throws. */
export function readEnvironment(win = globalThis.window) {
    const env = { urlLang: null, stored: null, inTelegram: false, telegramLanguage: null, navigatorLanguage: null };
    if (!win) return env;
    try { env.urlLang = new URLSearchParams((win.location && win.location.search) || '').get('lang'); } catch { /* no URL */ }
    try { env.stored = win.localStorage.getItem(STORAGE_KEY); } catch { /* blocked storage */ }
    try { env.navigatorLanguage = (win.navigator && win.navigator.language) || null; } catch { /* no navigator */ }
    try {
        let storedParams = false;
        try { storedParams = Boolean(win.sessionStorage && win.sessionStorage.getItem('__telegram__initParams')); } catch { /* blocked storage */ }
        env.inTelegram = Boolean(win.__tg && win.__tg.inTelegram) || detectLaunch({
            hash: (win.location && win.location.hash) || '',
            userAgent: (win.navigator && win.navigator.userAgent) || '',
            hasWebviewProxy: Boolean(win.TelegramWebviewProxy),
            hasStoredParams: storedParams,
        }).launched;
    } catch { /* not Telegram */ }
    env.telegramLanguage = env.inTelegram ? telegramLanguageCode(win) : null;
    return env;
}

/** Saves the player's choice; false when storage is blocked. */
export function saveLanguage(win, code) {
    try {
        win.localStorage.setItem(STORAGE_KEY, code);
        return true;
    } catch {
        return false;
    }
}
