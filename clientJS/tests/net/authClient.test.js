// Port of clientGodot/tests/test_auth.gd + the REST behaviours of auth_client.gd.
import { describe, it, expect, beforeEach } from 'vitest';
import { AuthClient, STORAGE_KEY, createSafeStorage } from '../../src/net/authClient.js';
import { createFakeFetch, createFakeStorage } from './fakeServer.js';

const BASE = 'http://localhost:5000';
const SESSION = { success: true, accessToken: 'tok', sessionId: 'sid', serverTime: 1, isGuest: false, outcome: null, guestCharacterCount: 0 };

function make(routes = {}, storage = createFakeStorage()) {
    const fetchFn = createFakeFetch(routes);
    return { auth: new AuthClient({ apiBase: BASE + '/', storage, fetchFn }), fetchFn, storage };
}

describe('token storage', () => {
    let auth;
    beforeEach(() => { ({ auth } = make()); });

    it('nothing stored means no session', () => {
        expect(auth.hasSession()).toBe(false);
        expect(auth.getAccessToken()).toBe('');
        expect(auth.getSessionId()).toBe('');
        expect(auth.isGuest()).toBe(false);
        expect(auth.isTelegram()).toBe(false);
        expect(auth.guestClaimFields()).toEqual({});
        expect(auth.loadTokens()).toBeNull();
    });

    it('saves and loads a camelCase session', () => {
        auth.saveTokens({ accessToken: 'tok', sessionId: 'sid', isGuest: false });
        expect(auth.hasSession()).toBe(true);
        expect(auth.getAccessToken()).toBe('tok');
        expect(auth.getSessionId()).toBe('sid');
        expect(auth.isGuest()).toBe(false);
    });

    it('reads PascalCase responses too', () => {
        auth.saveTokens({ AccessToken: 'tok2', SessionId: 'sid2', IsGuest: true });
        expect(auth.getAccessToken()).toBe('tok2');
        expect(auth.getSessionId()).toBe('sid2');
        expect(auth.isGuest()).toBe(true);
    });

    it('isGuest is a real boolean when absent', () => {
        auth.saveTokens({ accessToken: 't', sessionId: 's' });
        expect(auth.isGuest()).toBe(false);
        expect(typeof auth.isGuest()).toBe('boolean');
    });

    it('a guest session attaches its tokens as a claim; a normal one does not', () => {
        auth.saveTokens({ accessToken: 'guest-tok', sessionId: 'guest-sid', isGuest: true });
        expect(auth.guestClaimFields()).toEqual({ guestAccessToken: 'guest-tok', guestSessionId: 'guest-sid' });
        auth.saveTokens({ accessToken: 't', sessionId: 's', isGuest: false });
        expect(auth.guestClaimFields()).toEqual({});
    });

    it('logout forgets the session', () => {
        auth.saveTokens({ accessToken: 't', sessionId: 's' });
        auth.logout();
        expect(auth.hasSession()).toBe(false);
        expect(auth.loadTokens()).toBeNull();
    });

    it('a Telegram session is marked and a normal one is not', () => {
        auth.saveTokens({ accessToken: 't', sessionId: 's' }, '999000111');
        expect(auth.isTelegram()).toBe(true);
        expect(auth.isGuest()).toBe(false);
        expect(auth.guestClaimFields()).toEqual({});
        auth.saveTokens({ accessToken: 't2', sessionId: 's2' });
        expect(auth.isTelegram()).toBe(false);
        auth.saveTokens({ accessToken: 'g', sessionId: 'gs', isGuest: true });
        expect(auth.isTelegram()).toBe(false);
    });

    it('saving replaces the previous session', () => {
        auth.saveTokens({ accessToken: 'old', sessionId: 'old-sid', isGuest: true });
        auth.saveTokens({ accessToken: 'new', sessionId: 'new-sid', isGuest: false });
        expect(auth.getAccessToken()).toBe('new');
        expect(auth.isGuest()).toBe(false);
        expect(auth.guestClaimFields()).toEqual({});
    });

    it('corrupt stored data counts as no session', () => {
        const { auth: a, storage } = make();
        storage.setItem(STORAGE_KEY, '{not json');
        expect(a.hasSession()).toBe(false);
        storage.setItem(STORAGE_KEY, JSON.stringify({ accessToken: '' }));
        expect(a.hasSession()).toBe(false);
    });
});

describe('safe storage', () => {
    it('falls back to memory when the real storage throws', () => {
        const broken = {
            getItem() { throw new Error('blocked'); },
            setItem() { throw new Error('blocked'); },
            removeItem() { throw new Error('blocked'); },
        };
        const auth = new AuthClient({ apiBase: BASE, storage: broken, fetchFn: createFakeFetch() });
        auth.saveTokens({ accessToken: 't', sessionId: 's' });
        expect(auth.hasSession()).toBe(true);
        auth.logout();
        expect(auth.hasSession()).toBe(false);
    });

    it('works with no storage at all (node: no localStorage)', () => {
        const s = createSafeStorage(null);
        s.set('k', 'v');
        expect(s.get('k')).toBe('v');
        s.remove('k');
        expect(s.get('k')).toBeNull();
    });

    it('writes through to the real storage', () => {
        const { auth, storage } = make();
        auth.saveTokens({ accessToken: 't', sessionId: 's', isGuest: true });
        expect(JSON.parse(storage.data.get(STORAGE_KEY))).toEqual({ accessToken: 't', sessionId: 's', isGuest: true, telegramId: '' });
    });
});

describe('REST calls', () => {
    it('login posts the credentials to the base URL (trailing slash trimmed) and does not save the session', async () => {
        const { auth, fetchFn } = make({ 'POST /api/auth/login': { body: SESSION } });
        const res = await auth.login('a@b.c', 'pw');
        expect(res.ok).toBe(true);
        expect(res.body.accessToken).toBe('tok');
        expect(fetchFn.calls[0].url).toBe(BASE + '/api/auth/login');
        expect(fetchFn.calls[0].body).toEqual({ email: 'a@b.c', password: 'pw' });
        expect(fetchFn.calls[0].headers['Content-Type']).toBe('application/json');
        expect(auth.hasSession()).toBe(false);
    });

    it('login/register while a guest session is stored attach the claim fields', async () => {
        const { auth, fetchFn } = make({
            'POST /api/auth/login': { body: SESSION },
            'POST /api/auth/register': { body: { message: 'registered' } },
        });
        auth.saveTokens({ accessToken: 'gt', sessionId: 'gs', isGuest: true });
        await auth.login('a@b.c', 'pw');
        await auth.register('a@b.c', 'pw');
        for (const call of fetchFn.calls) {
            expect(call.body).toEqual({ email: 'a@b.c', password: 'pw', guestAccessToken: 'gt', guestSessionId: 'gs' });
        }
    });

    it('guestLogin sends no body and saves the session', async () => {
        const { auth, fetchFn } = make({ 'POST /api/auth/guest': { body: { ...SESSION, isGuest: true } } });
        const res = await auth.guestLogin();
        expect(res.ok).toBe(true);
        expect(fetchFn.calls[0].body).toBeNull();
        expect(auth.isGuest()).toBe(true);
        expect(auth.getSessionId()).toBe('sid');
    });

    it('loginTelegram sends initData, saves the session with the telegram marker and never stores initData', async () => {
        const { auth, fetchFn, storage } = make({ 'POST /api/auth/telegram': { body: SESSION } });
        const initData = 'query_id=AAA&user=%7B%7D&hash=SECRET_HASH';
        const res = await auth.loginTelegram(initData, '4242');
        expect(res.ok).toBe(true);
        expect(fetchFn.calls[0].body).toEqual({ initData });
        expect(auth.isTelegram()).toBe(true);
        expect(auth.isGuest()).toBe(false);
        expect(JSON.stringify([...storage.data.values()])).not.toContain('SECRET_HASH');
        await auth.loginTelegram(initData); // no id known
        expect(auth.isTelegram()).toBe(true);
    });

    it('non-2xx answers become { ok: false, status, error: message }', async () => {
        const { auth } = make({
            'POST /api/auth/login': { status: 401, body: { message: 'invalid credentials' } },
            'POST /api/auth/register': { status: 409, body: { message: 'email already registered' } },
            'POST /api/auth/telegram': { status: 503, body: { error: 'telegram_login_not_configured' } },
        });
        let res = await auth.login('a', 'b');
        expect(res).toMatchObject({ ok: false, status: 401, error: 'invalid credentials' });
        res = await auth.register('a', 'b');
        expect(res).toMatchObject({ ok: false, status: 409, error: 'email already registered' });
        res = await auth.loginTelegram('x');
        expect(res).toMatchObject({ ok: false, status: 503, error: 'telegram login failed' }); // fixed fallback text
    });

    it('a network failure is status 0 "could not reach server"', async () => {
        const { auth } = make({ 'POST /api/auth/login': () => { throw new TypeError('Failed to fetch'); } });
        const res = await auth.login('a', 'b');
        expect(res).toMatchObject({ ok: false, status: 0 });
        expect(res.error).toContain('could not reach server');
    });

    it('a non-JSON body is treated as empty and null fields are stripped', async () => {
        const { auth } = make({
            'POST /api/auth/login': { raw: '<html>bad gateway</html>', status: 502 },
            'POST /api/auth/register': { body: { message: null, accessToken: 'x', outcome: null } },
        });
        expect(await auth.login('a', 'b')).toMatchObject({ ok: false, status: 502, error: 'login failed', body: {} });
        const res = await auth.register('a', 'b');
        expect('outcome' in res.body).toBe(false);
    });

    it('logoutServer invalidates the stored session on the server, then forgets it', async () => {
        const { auth, fetchFn } = make({ 'POST /api/auth/logout': { body: { message: 'logged out' } } });
        auth.saveTokens({ accessToken: 't', sessionId: 'the-sid' });
        await auth.logoutServer();
        expect(fetchFn.calls[0].body).toEqual({ sessionId: 'the-sid' });
        expect(auth.hasSession()).toBe(false);
        await auth.logoutServer(); // nothing stored: no request
        expect(fetchFn.calls).toHaveLength(1);
    });

    it('aborts a request that takes longer than the timeout', async () => {
        const timers = {
            fns: [],
            setTimeout(fn) { this.fns.push(fn); return this.fns.length; },
            clearTimeout() {},
        };
        const fetchFn = (url, init) => new Promise((resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
        const auth = new AuthClient({ apiBase: BASE, storage: createFakeStorage(), fetchFn, timers });
        const pending = auth.login('a', 'b');
        timers.fns[0](); // the timeout fires
        expect(await pending).toMatchObject({ ok: false, status: 0 });
    });
});

describe('claim helpers', () => {
    it('claimInfo and hasSessionIn read both casings', () => {
        expect(AuthClient.claimInfo({ outcome: 'switched', guestCharacterCount: 3 })).toEqual({ outcome: 'switched', guestCharacterCount: 3 });
        expect(AuthClient.claimInfo({ Outcome: 'merged', GuestCharacterCount: 1 })).toEqual({ outcome: 'merged', guestCharacterCount: 1 });
        expect(AuthClient.claimInfo({})).toEqual({ outcome: '', guestCharacterCount: 0 });
        expect(AuthClient.hasSessionIn({ AccessToken: 'x' })).toBe(true);
        expect(AuthClient.hasSessionIn({ message: 'registered' })).toBe(false);
    });
});
