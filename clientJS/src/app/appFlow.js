// Pure decisions and texts of the app flow (port of the static helpers of clientGodot/src/app/app.gd), kept apart from
// app.js so they are unit-tested without a DOM.

import { isMobileDevice } from '../core/device.js';
import { SCHEME_JOYSTICK, SCHEME_MOUSE } from '../model/controlSettings.js';
import { intId as wireId } from '../model/read.js';

export const OFFLINE_TEXT = 'Cannot reach the server. Check your connection and try again.';
export const SESSION_REPLACED_TEXT = 'This character was logged in from another place, so this session was closed.';
export const RECONNECT_FAILED_TEXT = 'Failed to restore the connection. Please log in again.';
export const REGISTERED_TEXT = 'Registration successful, please log in';
export const WORLD_MISSING_TEXT = 'The world is not available yet.';

/** The line the login screen shows when the automatic Telegram login did not work (the plain forms stay usable). */
export function telegramFailureText(status, serverMessage = '') {
    switch (Number(status)) {
        case 0: return OFFLINE_TEXT;
        case 503: return 'Telegram login is not set up on this server. Use email or guest.';
        case 401: return 'Telegram login was refused (open the game again from Telegram). Use email or guest.';
        default: return `Telegram login failed (${serverMessage !== '' ? serverMessage : `error ${status}`}). Use email or guest.`;
    }
}

/** The text for a failed connect: "unreachable" gets the friendly line, a rejection keeps the server's own message. */
export function connectFailureText(error, offline) {
    return offline ? OFFLINE_TEXT : String(error || OFFLINE_TEXT);
}

/**
 * What an auth answer asks of the caller: { outcome, count, confirm, confirmText }. "switched" = the server made no changes
 * and the guest account (with `count` characters) would be left behind, so the user must confirm first.
 */
export function claimDecision(info) {
    const outcome = String((info && info.outcome) || '');
    const count = Number((info && info.guestCharacterCount) || 0);
    return {
        outcome,
        count,
        confirm: outcome === 'switched',
        confirmText: `You have ${count} guest character(s) that will be left behind if you switch accounts. Continue?`,
    };
}

/** The Telegram launch string to log in with, or '' (no Telegram, no data, or `?tglogin=0`). */
export function telegramInitDataToUse(config, initData) {
    return config && config.telegramAutologin && typeof initData === 'string' ? initData : '';
}

/**
 * The bot's "Enter the game" button opens the Mini App with `?enter=1` (`config.enterDirect`): the id of the one character to enter
 * at once instead of showing the lobby, or null (the lobby as usual). Only when the flag is up, no character was entered earlier in
 * this page life (`entered`) and the account has exactly one character; with none or several the player has a choice to make.
 */
export function directEntryId({ flag, entered, characters }) {
    if (!flag || entered || !Array.isArray(characters) || characters.length !== 1) return null;
    const id = wireId(characters[0] && characters[0].id);
    return id > 0 ? id : null;
}

/**
 * First-run control scheme (config.gd scheme_for_features): the stick on phones and tablets (an Android / iOS browser or a
 * Telegram client on one), the mouse everywhere else. Deliberately NOT "has a touch screen": a touch laptop stays on the mouse.
 */
export function defaultControlScheme({ userAgent = '', tgPlatform = '', maxTouchPoints = 0, phoneParam = null } = {}) {
    return isMobileDevice({ userAgent, tgPlatform, maxTouchPoints, phoneParam }) ? SCHEME_JOYSTICK : SCHEME_MOUSE;
}

/** A localStorage-like { getItem, setItem } that never throws (a Telegram WebView or private window may block it). */
export function safeLocalStorage(win = globalThis.window) {
    return {
        getItem(key) {
            try { return win.localStorage.getItem(key); } catch { return null; }
        },
        setItem(key, value) {
            try { win.localStorage.setItem(key, value); } catch { /* the preference just is not saved */ }
        },
    };
}
