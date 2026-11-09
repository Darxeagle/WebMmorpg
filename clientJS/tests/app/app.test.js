import { describe, it, expect, beforeEach } from 'vitest';
import { App } from '../../src/app/app.js';
import { Emitter } from '../../src/core/emitter.js';
import { GameState } from '../../src/model/gameState.js';
import { createHudProxy } from '../../src/app/hudProxy.js';
import { useDocument } from '../../src/ui/dom.js';
import { makeFakeDocument, FakeNode, find, byClass } from '../ui/fakeDom.js';
import { OFFLINE_TEXT, SESSION_REPLACED_TEXT, RECONNECT_FAILED_TEXT, WORLD_MISSING_TEXT } from '../../src/app/appFlow.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

function makeSession({ hasSession = false, connect = { ok: true, characters: [], error: '', offline: false }, loginTelegram = { ok: true, status: 200, body: {}, error: '' } } = {}) {
    const s = new Emitter();
    const calls = [];
    s.calls = calls;
    s.config = { telegramAutologin: true };
    s.router = { on() {} };
    s.clock = { now: () => 1 };
    s.commands = {};
    s.reconnector = new Emitter();
    let stored = hasSession;
    s.auth = {
        hasSession: () => stored,
        isGuest: () => false,
        isTelegram: () => false,
        logout: () => { calls.push('auth.logout'); stored = false; },
        logoutServer: async () => { calls.push('auth.logoutServer'); stored = false; },
        saveTokens: (b) => calls.push(['saveTokens', b]),
        loginTelegram: async (data, id) => { calls.push(['loginTelegram', data, id]); return loginTelegram; },
        login: async () => ({ ok: true, status: 200, body: { accessToken: 'a', outcome: '' }, error: '' }),
        register: async () => ({ ok: true, status: 200, body: { message: 'registered' }, error: '' }),
        guestLogin: async () => { calls.push('guestLogin'); return { ok: true, status: 200, body: { accessToken: 'g' }, error: '' }; },
    };
    s.connectAndListCharacters = async () => { calls.push('connect'); if (connect.ok) s.emit('characterList', connect.characters); return connect; };
    s.closeConnection = () => calls.push('closeConnection');
    s.requestCharacterList = async () => ({ ok: true, value: [{ id: 1, name: 'New', level: 1 }] });
    s.createCharacter = async (name) => { calls.push(['create', name]); return { ok: true, value: { success: true } }; };
    s.enterGame = async (id) => {
        calls.push(['enterGame', id]);
        s.emit('characterSelected', { characterId: id, mapId: 'starter_village', isGuest: false, isTelegram: false });
        return { ok: true, characterId: id, mapId: 'starter_village', error: '' };
    };
    return s;
}

// The real proxy; `attachGui()` stands in for the gui HUD the world attaches (it records what the proxy tells it).
function makeHud() {
    const hud = createHudProxy();
    hud.attachGui = () => {
        const gui = { events: new Emitter(), active: false, notice: '', banner: { shown: false, show() { this.shown = true; }, hide() { this.shown = false; } },
            setActive(on) { this.active = on; }, showNotice(t) { this.notice = t; }, flash() {} };
        hud.attach(gui);
        return gui;
    };
    return hud;
}

function setup({ session, loadWorld, tg = null, shell = null, reload } = {}) {
    const doc = makeFakeDocument();
    useDocument(doc);
    const win = new FakeNode('window');
    win.navigator = { userAgent: 'Chrome', maxTouchPoints: 0 };
    win.location = { reload: reload || (() => {}) };
    if (tg) win.__tg = tg;
    const root = new FakeNode('div');
    const hud = makeHud();
    const worlds = [];
    const app = new App({
        root, session, win, doc, shell,
        loadGame: async () => ({ createGame: () => ({ state: new GameState({ storage: null }), hud, controllers: null }) }),
        loadWorld: loadWorld || (async () => ({ startWorld: async (a) => { const w = { args: a, disposed: false, paused: [], dispose() { this.disposed = true; }, pause(r) { this.paused.push(['pause', r]); }, resume(r) { this.paused.push(['resume', r]); } }; worlds.push(w); return w; } })),
        log: { warn() {}, error() {}, log() {} },
    });
    return { app, hud, worlds, win, doc };
}

const errorText = (app) => app.login.el.children.length ? find(app.login.el, byClass('error-line')).textContent : '';
const visible = (el) => !el.classList.contains('hidden');

describe('App start-up', () => {
    it('shows the login form when there is no stored session and no Telegram', async () => {
        const { app } = setup({ session: makeSession() });
        await app.start();
        expect(app.mode).toBe('login');
        expect(visible(app.login.el)).toBe(true);
        expect(visible(app.characters.el)).toBe(false);
    });

    it('a stored session goes straight to the character list', async () => {
        const session = makeSession({ hasSession: true, connect: { ok: true, characters: [{ id: 1, name: 'A', level: 2 }], error: '', offline: false } });
        const { app } = setup({ session });
        await app.start();
        expect(app.mode).toBe('lobby');
        expect(visible(app.characters.el)).toBe(true);
        expect(visible(app.login.el)).toBe(false);
        expect(find(app.characters.el, byClass('c-name')).textContent).toBe('A');
    });

    it('an unreachable server keeps the stored login and says so', async () => {
        const session = makeSession({ hasSession: true, connect: { ok: false, characters: [], error: 'x', offline: true } });
        const { app } = setup({ session });
        await app.start();
        expect(app.mode).toBe('login');
        expect(errorText(app)).toBe(OFFLINE_TEXT);
        expect(session.calls).not.toContain('auth.logout');
    });

    it('a rejected session is forgotten', async () => {
        const session = makeSession({ hasSession: true, connect: { ok: false, characters: [], error: 'Invalid session', offline: false } });
        const { app } = setup({ session });
        await app.start();
        expect(session.calls).toContain('auth.logout');
        expect(errorText(app)).toBe('Invalid session');
    });

    it('Telegram: logs in with initData, replaces the stored session, opens the create dialog with the suggested name for a new account', async () => {
        const session = makeSession({ hasSession: true });
        const tg = { inTelegram: true, platform: 'android', initData: 'signed', user: { id: 77, first_name: 'Anna Maria' } };
        const { app } = setup({ session, tg });
        await app.start();
        expect(session.calls[0]).toEqual(['loginTelegram', 'signed', '77']);
        expect(app.mode).toBe('lobby');
        expect(app.characters.isCreateOpen()).toBe(true);
        const nameInput = find(app.characters.el, (n) => n.tagName === 'INPUT');
        expect(nameInput.value).toBe('Anna_Maria');
    });

    it('Telegram: a refused login shows the login form with the matching text', async () => {
        const session = makeSession({ loginTelegram: { ok: false, status: 401, body: {}, error: 'bad' } });
        const tg = { inTelegram: true, platform: 'ios', initData: 'signed', user: {} };
        const { app } = setup({ session, tg });
        await app.start();
        expect(app.mode).toBe('login');
        expect(errorText(app)).toContain('refused');
    });

    it('?tglogin=0 skips the automatic Telegram login', async () => {
        const session = makeSession();
        session.config.telegramAutologin = false;
        const { app } = setup({ session, tg: { inTelegram: true, initData: 'signed' } });
        await app.start();
        expect(session.calls).not.toContainEqual(['loginTelegram', 'signed', '']);
        expect(app.mode).toBe('login');
    });

    it('waits for the shell and calls appReady once the first screen is up', async () => {
        const order = [];
        const shell = { ready: Promise.resolve().then(() => order.push('ready')), appReady: () => order.push('appReady') };
        const { app } = setup({ session: makeSession(), shell });
        await app.start();
        expect(order).toEqual(['ready', 'appReady']);
    });
});

describe('App lobby', () => {
    it('guest login with no characters opens the create dialog; creating refreshes the list', async () => {
        const session = makeSession();
        const { app } = setup({ session });
        await app.start();
        app.login.events.emit('guest');
        await flush();
        expect(app.mode).toBe('lobby');
        expect(app.characters.isCreateOpen()).toBe(true);
        app.characters.events.emit('create', 'JS123');
        await flush();
        expect(session.calls).toContainEqual(['create', 'JS123']);
        expect(app.characters.isCreateOpen()).toBe(false);
        expect(find(app.characters.el, byClass('c-name')).textContent).toBe('New');
    });

    it('an empty name is refused locally', async () => {
        const session = makeSession();
        const { app } = setup({ session });
        await app.start();
        app.characters.events.emit('create', '');
        await flush();
        expect(session.calls.some((c) => Array.isArray(c) && c[0] === 'create')).toBe(false);
    });

    it('register without a session in the answer asks to log in', async () => {
        const { app } = setup({ session: makeSession() });
        await app.start();
        app.login.events.emit('register', 'a@b.c', 'pw');
        await flush();
        expect(errorText(app)).toBe('Registration successful, please log in');
    });
});

describe('App in game', () => {
    it('enter game: resets the state, shows the HUD, starts the world with the contract arguments', async () => {
        const session = makeSession({ connect: { ok: true, characters: [{ id: 5, name: 'Hero', level: 1 }], error: '', offline: false } });
        const { app, hud, worlds } = setup({ session });
        session.auth.hasSession = () => true;
        await app.start();
        await flush();
        app.characters.events.emit('enter', 5);
        await flush();
        await flush();
        expect(app.mode).toBe('game');
        expect(hud.isActive()).toBe(true);
        expect(app.game.state.selfPlayer.id).toBe(5);
        expect(app.game.state.currentMapId).toBe('starter_village');
        expect(visible(app.characters.el)).toBe(false);
        expect(worlds.length).toBe(1);
        expect(Object.keys(worlds[0].args).sort()).toEqual(['canvasHost', 'config', 'inputs', 'session', 'state']);
        expect(worlds[0].args.canvasHost).toBe(app.canvasHost);
        expect(Object.keys(worlds[0].args.inputs).sort()).toEqual(['controllers', 'hud', 'viewport']);
        expect(worlds[0].args.inputs.hud).toBe(hud);
    });

    it('a missing world module shows the placeholder instead of crashing', async () => {
        const session = makeSession({ hasSession: true, connect: { ok: true, characters: [{ id: 5, name: 'Hero', level: 1 }], error: '', offline: false } });
        const { app } = setup({ session, loadWorld: async () => { throw new Error('nope'); } });
        await app.start();
        app.characters.events.emit('enter', 5);
        await flush();
        await flush();
        expect(app.mode).toBe('game');
        expect(app.notice.textContent).toBe(WORLD_MISSING_TEXT);
        expect(visible(app.notice)).toBe(true);
    });

    it('re-entering (after a reconnect) restarts the world and disposes the old one', async () => {
        const session = makeSession({ hasSession: true, connect: { ok: true, characters: [{ id: 5, name: 'Hero', level: 1 }], error: '', offline: false } });
        const { app, worlds } = setup({ session });
        await app.start();
        app.characters.events.emit('enter', 5);
        await flush();
        await flush();
        session.emit('characterSelected', { characterId: 5, mapId: 'walled_town', isGuest: false, isTelegram: false });
        await flush();
        await flush();
        expect(worlds.length).toBe(2);
        expect(worlds[0].disposed).toBe(true);
        expect(app.game.state.currentMapId).toBe('walled_town');
    });

    it('logout, switch character and session-replaced all leave the game', async () => {
        const session = makeSession({ hasSession: true, connect: { ok: true, characters: [{ id: 5, name: 'Hero', level: 1 }], error: '', offline: false } });
        const { app, hud, worlds } = setup({ session });
        await app.start();
        app.characters.events.emit('enter', 5);
        await flush();
        await flush();

        hud.events.emit('switch_character');
        await flush();
        expect(app.mode).toBe('lobby');
        expect(hud.isActive()).toBe(false);
        expect(worlds[0].disposed).toBe(true);
        expect(app.game.state.selfPlayer).toBe(null);

        app.characters.events.emit('enter', 5);
        await flush();
        await flush();
        session.emit('sessionReplaced', '');
        expect(app.mode).toBe('login');
        expect(errorText(app)).toBe(SESSION_REPLACED_TEXT);
        expect(session.calls).toContain('closeConnection');

        app.characters.events.emit('logout');
        await flush();
        expect(session.calls).toContain('auth.logoutServer');
        expect(app.mode).toBe('login');
    });
});

describe('App: nothing of the DOM over a running world (D21)', () => {
    async function inGame() {
        const session = makeSession({ hasSession: true, connect: { ok: true, characters: [{ id: 5, name: 'Hero', level: 1 }], error: '', offline: false } });
        const ctx = setup({ session });
        await ctx.app.start();
        ctx.app.characters.events.emit('enter', 5);
        await flush();
        await flush();
        return { session, ...ctx };
    }

    it('every DOM screen is display:none (class hidden) while in game', async () => {
        const { app } = await inGame();
        expect(app.mode).toBe('game');
        for (const part of [app.login.el, app.characters.el, app.claim.el, app.confirm.el, app.banner.el, app.notice]) expect(visible(part)).toBe(false);
    });

    it('the reconnect strip goes to the canvas once the gui HUD is attached, and to the DOM before', async () => {
        const { app, hud, session } = await inGame();
        session.reconnector.emit('start'); // no gui yet (the world is a stub): the DOM strip
        expect(app.banner.isShown()).toBe(true);
        session.reconnector.emit('cancelled');
        const gui = hud.attachGui();
        session.reconnector.emit('start');
        expect(app.banner.isShown()).toBe(false);
        expect(gui.banner.shown).toBe(true);
        session.reconnector.emit('recovered', { reentered: true });
        expect(gui.banner.shown).toBe(false);
    });

    it('a DOM strip that was up before the canvas existed moves into the canvas when the world starts', async () => {
        const session = makeSession({ hasSession: true, connect: { ok: true, characters: [{ id: 5, name: 'Hero', level: 1 }], error: '', offline: false } });
        let gui = null;
        const { app, hud } = setup({ session, loadWorld: async () => ({ startWorld: async () => { gui = hud.attachGui(); return { dispose() {} }; } }) });
        await app.start();
        session.reconnector.emit('start');
        expect(app.banner.isShown()).toBe(true);
        app.characters.events.emit('enter', 5);
        await flush();
        await flush();
        expect(app.banner.isShown()).toBe(false);
        expect(gui.banner.shown).toBe(false); // _onCharacterSelected hid it first; nothing is shown twice
    });

    it('the guest account dialog (DOM) pauses the world while it is open', async () => {
        const { app, hud, worlds } = await inGame();
        hud.events.emit('link_account');
        expect(app.claim.isOpen()).toBe(true);
        app.claim.close();
        expect(worlds[0].paused).toEqual([['pause', 'claim'], ['resume', 'claim']]);
    });
});

describe('App reconnect and claim', () => {
    it('shows the banner while the Reconnector runs and gives up to the login screen', async () => {
        const session = makeSession({ hasSession: true, connect: { ok: true, characters: [], error: '', offline: false } });
        const { app } = setup({ session });
        await app.start();
        session.reconnector.emit('start');
        expect(app.banner.isShown()).toBe(true);
        session.reconnector.emit('gaveUp');
        await flush();
        expect(app.banner.isShown()).toBe(false);
        expect(app.mode).toBe('login');
        expect(errorText(app)).toBe(RECONNECT_FAILED_TEXT);
        expect(session.calls).toContain('auth.logout');
    });

    it('a recovered connection in the lobby hides the banner and keeps the list', async () => {
        const session = makeSession({ hasSession: true, connect: { ok: true, characters: [{ id: 1, name: 'A', level: 1 }], error: '', offline: false } });
        const { app } = setup({ session });
        await app.start();
        session.reconnector.emit('start');
        session.reconnector.emit('recovered', { reentered: false });
        expect(app.banner.isShown()).toBe(false);
        expect(app.mode).toBe('lobby');
    });

    it('a "switched" claim needs a confirmation; declined changes nothing, confirmed swaps the session and reloads', async () => {
        let reloads = 0;
        const session = makeSession();
        session.auth.login = async () => ({ ok: true, status: 200, body: { accessToken: 'new', outcome: 'switched', guestCharacterCount: 2 }, error: '' });
        const { app } = setup({ session, reload: () => { reloads++; } });
        await app.start();

        app.login.events.emit('login', 'a@b.c', 'pw');
        await flush();
        expect(app.confirm.isOpen()).toBe(true);
        find(app.confirm.el, (n) => n.tagName === 'BUTTON' && n.textContent === 'Cancel').dispatch('click');
        await flush();
        expect(session.calls.some((c) => Array.isArray(c) && c[0] === 'saveTokens')).toBe(false);
        expect(reloads).toBe(0);

        app.login.events.emit('login', 'a@b.c', 'pw');
        await flush();
        find(app.confirm.el, (n) => n.tagName === 'BUTTON' && n.textContent === 'Continue').dispatch('click');
        await flush();
        expect(session.calls).toContain('auth.logoutServer');
        expect(session.calls.some((c) => Array.isArray(c) && c[0] === 'saveTokens')).toBe(true);
        expect(reloads).toBe(1);
    });

    it('a "merged" claim saves the session and goes on to the character list', async () => {
        const session = makeSession();
        session.auth.login = async () => ({ ok: true, status: 200, body: { accessToken: 'new', outcome: 'merged' }, error: '' });
        const { app } = setup({ session });
        await app.start();
        app.login.events.emit('login', 'a@b.c', 'pw');
        await flush();
        expect(session.calls.some((c) => Array.isArray(c) && c[0] === 'saveTokens')).toBe(true);
        expect(app.mode).toBe('lobby');
    });
});
