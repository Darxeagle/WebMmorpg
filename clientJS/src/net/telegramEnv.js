// What the hosting page says about running as a Telegram Mini App (port of clientGodot/src/logic/telegram_env.gd).
// The pure parsers take the `window.__tg` shape ({inTelegram, platform, version, initData, user, startParam}) and
// `window.__tgSafeArea` ({top, right, bottom, left}, CSS px). readTg(win) builds that shape from either the shell's
// `window.__tg` or Telegram's own `window.Telegram.WebApp`. Outside Telegram every answer is "no" / empty / zero.
// `initData` is the signed launch string the server verifies (POST /api/auth/telegram): never store or log it.

/** The server's character-name rule (CharacterService.NamePattern: ^[A-Za-z0-9_]{3,16}$). */
export const MIN_NAME_LENGTH = 3;
export const MAX_NAME_LENGTH = 16;
/** Largest safe-area inset taken from the page, per side, in CSS px (a garbage value must not eat the screen). */
export const MAX_INSET_CSS = 200;

/** The `__tg` object of a window-like, building it from `Telegram.WebApp` when the shell did not provide one. {} when neither exists. */
export function readTg(win = globalThis) {
    if (win && win.__tg && typeof win.__tg === 'object') return win.__tg;
    const app = win && win.Telegram && win.Telegram.WebApp;
    if (!app) return {};
    const platform = String(app.platform || '');
    return {
        inTelegram: platform !== '' && platform !== 'unknown',
        platform,
        version: String(app.version || ''),
        initData: String(app.initData || ''),
        user: app.initDataUnsafe && app.initDataUnsafe.user ? app.initDataUnsafe.user : null,
        startParam: app.initDataUnsafe && app.initDataUnsafe.start_param ? String(app.initDataUnsafe.start_param) : '',
    };
}

/** True when the page is a Telegram Mini App. */
export function inTelegram(tg) {
    return Boolean(tg && tg.inTelegram);
}

/** The platform Telegram reports ("android", "ios", "tdesktop", "weba"...), '' outside Telegram. */
export function platform(tg) {
    return inTelegram(tg) ? String(tg.platform || '') : '';
}

/** The raw launch data string, '' when there is none. */
export function initData(tg) {
    return tg && typeof tg.initData === 'string' ? tg.initData : '';
}

/** The Telegram user the page announces (UNVERIFIED: only good for a default name and for display), {} when there is none. */
export function user(tg) {
    const u = tg && tg.user;
    if (typeof u === 'string') {
        try {
            const parsed = JSON.parse(u);
            return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        } catch {
            return {};
        }
    }
    return u !== null && typeof u === 'object' && !Array.isArray(u) ? u : {};
}

/** The Telegram user id as a decimal string ('' when the user has none). */
export function userId(userObj) {
    const id = userObj ? userObj.id : undefined;
    if (typeof id === 'number' && Number.isFinite(id)) return String(Math.trunc(id));
    return '';
}

function cleanName(raw) {
    let out = '';
    for (const ch of String(raw ?? '').trim()) {
        if (ch === ' ') out += '_';
        else if (/[A-Za-z0-9_]/.test(ch)) out += ch;
    }
    return out.slice(0, MAX_NAME_LENGTH);
}

/**
 * What the character-name field starts with for a Telegram user: the first name, else the username, cut down to what
 * the server accepts (letters, digits, underscore, 3..16 characters; spaces become underscores). '' when neither gives
 * at least 3 usable characters.
 */
export function suggestedCharacterName(userObj) {
    for (const key of ['first_name', 'username']) {
        const cleaned = cleanName(userObj ? userObj[key] : '');
        if (cleaned.length >= MIN_NAME_LENGTH) return cleaned;
    }
    return '';
}

/** The safe-area insets (CSS px) as {left, top, right, bottom}, each limited to 0..MAX_INSET_CSS; anything unparsable is 0. */
export function safeInsets(safeArea) {
    const out = { left: 0, top: 0, right: 0, bottom: 0 };
    if (!safeArea || typeof safeArea !== 'object') return out;
    for (const side of Object.keys(out)) {
        const v = Number(safeArea[side]);
        out[side] = Number.isFinite(v) ? Math.min(Math.max(v, 0), MAX_INSET_CSS) : 0;
    }
    return out;
}

/** Telegram's own header buttons (Close on the left, the menu on the right) drawn over the page in fullscreen. */
export const DEFAULT_HEADER_SIDE_CSS = 90;

/**
 * The band the Telegram header covers, in CSS px, from `window.__tgHeader` ({top, height, left, right}): `top` is the device status bar above it,
 * `height` the header's own row (Telegram's contentSafeAreaInset.top), `left` / `right` the room its buttons take at each end. Everything 0 when the
 * page is not under a header (a browser, or a Telegram client that keeps its header outside the page).
 */
export function headerBand(win = globalThis) {
    const out = { top: 0, height: 0, left: 0, right: 0 };
    const raw = win && win.__tgHeader;
    if (!raw || typeof raw !== 'object') return out;
    const clamp = (v) => (Number.isFinite(Number(v)) ? Math.min(Math.max(Number(v), 0), MAX_INSET_CSS) : 0);
    out.top = clamp(raw.top);
    out.height = clamp(raw.height);
    if (out.height > 0) {
        out.left = raw.left === undefined ? DEFAULT_HEADER_SIDE_CSS : clamp(raw.left);
        out.right = raw.right === undefined ? DEFAULT_HEADER_SIDE_CSS : clamp(raw.right);
    }
    return out;
}
