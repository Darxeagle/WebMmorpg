// REST auth + token storage (port of clientGodot/src/net/auth_client.gd).
//
// Every call resolves to { ok, body, status, error } and never throws. login()/register() deliberately do NOT save the
// response: whether that is safe depends on AuthResult.outcome (a guest-claiming login can come back "switched", which
// needs a user confirmation first), which only the caller decides (see claimInfo()). guestLogin() and loginTelegram()
// save at once: a fresh guest or Telegram user is never a claim scenario.
// Telegram initData is sent to the server and NEVER stored or logged.

import { defaultTimers } from './timers.js';
import { stripNulls } from './wire.js';
import { either } from '../model/read.js';
import { t } from '../i18n/index.js';

export const STORAGE_KEY = 'webrpg.auth';
export const REQUEST_TIMEOUT_MS = 15000;

/**
 * localStorage (or any getItem/setItem/removeItem object) that never throws: a Telegram WebView or a private window may
 * block it, so every access is wrapped and an in-memory copy takes over when the real one fails.
 */
export function createSafeStorage(candidate) {
    const memory = new Map();
    let backend = candidate;
    if (backend === undefined) {
        try {
            backend = globalThis.localStorage;
        } catch {
            backend = null;
        }
    }
    return {
        get(key) {
            if (backend) {
                try {
                    const v = backend.getItem(key);
                    if (v !== null && v !== undefined) return v;
                } catch { /* fall through to memory */ }
            }
            return memory.has(key) ? memory.get(key) : null;
        },
        set(key, value) {
            memory.set(key, value);
            if (backend) {
                try { backend.setItem(key, value); } catch { /* the memory copy keeps this page session working */ }
            }
        },
        remove(key) {
            memory.delete(key);
            if (backend) {
                try { backend.removeItem(key); } catch { /* ignore */ }
            }
        },
    };
}

export class AuthClient {
    /**
     * @param {{apiBase: string, storage?: object, fetchFn?: Function, timeoutMs?: number, timers?: object}} opts
     *   `storage` = a localStorage-like object (default: window.localStorage); `fetchFn` = fetch (default: the global).
     */
    constructor({ apiBase, storage, fetchFn, timeoutMs = REQUEST_TIMEOUT_MS, timers = defaultTimers } = {}) {
        this.apiBase = String(apiBase || '').replace(/\/+$/, '');
        this.store = createSafeStorage(storage);
        this._fetch = fetchFn || ((...args) => globalThis.fetch(...args));
        this.timeoutMs = timeoutMs;
        this.timers = timers;
    }

    // --- REST ------------------------------------------------------------------------------------------------

    register(email, password) {
        return this._post('/api/auth/register', { email, password, ...this.guestClaimFields() }, t('error.register_failed'));
    }

    login(email, password) {
        return this._post('/api/auth/login', { email, password, ...this.guestClaimFields() }, t('error.login_failed'));
    }

    /** A brand-new anonymous guest session (no body, nothing to claim); saved at once. */
    async guestLogin() {
        const res = await this._post('/api/auth/guest', null, t('error.guest_login_failed'));
        if (res.ok) this.saveTokens(res.body);
        return res;
    }

    /**
     * Telegram Mini App login: the page's raw initData goes to the server (it verifies the signature); the session is saved.
     * `telegramId` (the page's unverified user id, '' if unknown) is stored beside the tokens only to know the session is a
     * Telegram one. The initData itself is never stored.
     */
    async loginTelegram(initData, telegramId = '') {
        const res = await this._post('/api/auth/telegram', { initData }, t('error.telegram_login_failed'));
        if (res.ok) this.saveTokens(res.body, telegramId !== '' ? telegramId : '-');
        return res;
    }

    /** Best-effort server-side invalidation of the stored session, then forget the tokens locally. */
    async logoutServer() {
        const stored = this.loadTokens();
        if (stored) await this._post('/api/auth/logout', { sessionId: stored.sessionId }, 'logout failed'); // i18n-ok: never shown, the answer of a best-effort logout is ignored
        this.logout();
    }

    /** Forget the stored session. */
    logout() {
        this.store.remove(STORAGE_KEY);
    }

    // --- token storage -----------------------------------------------------------------------------------------

    /** Saves a session from an AuthResult body (camelCase or PascalCase), replacing any previous one. */
    saveTokens(payload, telegramId = '') {
        this.store.set(STORAGE_KEY, JSON.stringify({
            accessToken: String(either(payload, 'accessToken', 'AccessToken', '')),
            sessionId: String(either(payload, 'sessionId', 'SessionId', '')),
            isGuest: Boolean(either(payload, 'isGuest', 'IsGuest', false)),
            telegramId: String(telegramId || ''),
        }));
    }

    /** { accessToken, sessionId, isGuest, telegramId } or null when nothing usable is stored. */
    loadTokens() {
        const raw = this.store.get(STORAGE_KEY);
        if (!raw) return null;
        try {
            const t = JSON.parse(raw);
            if (!t || typeof t.accessToken !== 'string' || t.accessToken === '') return null;
            return {
                accessToken: t.accessToken,
                sessionId: String(t.sessionId || ''),
                isGuest: Boolean(t.isGuest),
                telegramId: String(t.telegramId || ''),
            };
        } catch {
            return null;
        }
    }

    hasSession() {
        const t = this.loadTokens();
        return t !== null && t.sessionId !== '';
    }

    getAccessToken() {
        const t = this.loadTokens();
        return t ? t.accessToken : '';
    }

    getSessionId() {
        const t = this.loadTokens();
        return t ? t.sessionId : '';
    }

    /** True when the stored session belongs to an anonymous guest account. */
    isGuest() {
        const t = this.loadTokens();
        return t !== null && t.isGuest;
    }

    /** True when the stored session came from a Telegram login (the Mini App has no logout: Telegram is the identity). */
    isTelegram() {
        const t = this.loadTokens();
        return t !== null && t.telegramId !== '';
    }

    /** Guest-claim fields for a login/register body: only when the CURRENTLY stored session is itself a guest's. */
    guestClaimFields() {
        const t = this.loadTokens();
        if (!t || !t.isGuest) return {};
        return { guestAccessToken: t.accessToken, guestSessionId: t.sessionId };
    }

    // --- helpers for the caller's claim flow ---------------------------------------------------------------------

    /** Whether an auth body carries a session (a plain register answers a bare {message: "registered"} without one). */
    static hasSessionIn(body) {
        return either(body, 'accessToken', 'AccessToken') !== null;
    }

    /** { outcome: ''|'merged'|'switched', guestCharacterCount } of a login/register answer. "switched" needs a user confirmation. */
    static claimInfo(body) {
        return {
            outcome: String(either(body, 'outcome', 'Outcome', '')),
            guestCharacterCount: Number(either(body, 'guestCharacterCount', 'GuestCharacterCount', 0)) || 0,
        };
    }

    // --- transport -------------------------------------------------------------------------------------------------

    async _post(path, body, fallbackError) {
        const unreachable = { ok: false, body: {}, status: 0, error: t('error.unreachable', { server: this.apiBase }) };
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = this.timers.setTimeout(() => controller && controller.abort(), this.timeoutMs);
        let res;
        let raw;
        try {
            res = await this._fetch(this.apiBase + path, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: body === null ? undefined : JSON.stringify(body),
                signal: controller ? controller.signal : undefined,
            });
            raw = await res.text();
        } catch {
            return unreachable;
        } finally {
            this.timers.clearTimeout(timer);
        }

        let parsed = {};
        try {
            const value = raw ? JSON.parse(raw) : {};
            if (value !== null && typeof value === 'object' && !Array.isArray(value)) parsed = stripNulls(value);
        } catch { /* a non-JSON body (proxy error page) is treated as empty */ }

        const status = Number(res.status) || 0;
        if (status < 200 || status >= 300) {
            const message = typeof parsed.message === 'string' && parsed.message !== '' ? parsed.message : fallbackError;
            return { ok: false, body: parsed, status, error: message };
        }
        return { ok: true, body: parsed, status, error: '' };
    }
}
