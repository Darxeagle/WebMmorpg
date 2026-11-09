// The bot's "Enter the game" button (?enter=1): the App over a REAL Session on the fake server and the real game assembly (createGame),
// so the whole path is covered: login -> character list -> SelectCharacter -> Spawned -> the burst (an orphan hero that is already fighting).
import { describe, it, expect } from 'vitest';
import { App } from '../../src/app/app.js';
import { createGame } from '../../src/app/gameModules.js';
import { resolveConfig } from '../../src/net/config.js';
import { Emitter } from '../../src/core/emitter.js';
import { AutoMode } from '../../src/model/controlSettings.js';
import { useDocument } from '../../src/ui/dom.js';
import { makeFakeDocument, FakeNode } from '../ui/fakeDom.js';
import { createFakeFetch } from '../net/fakeServer.js';
import { makeSession } from '../net/testSession.js';

const flush = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 6; i++) await flush(); };

const HERO = { id: 7, name: 'Wolfbane', level: 1 };
const FIGHTING = { type: 'AutoBattleStatus', payload: { enabled: true, status: 'fighting', reason: '', targetId: -3, skills: [] } };
const TG = { inTelegram: true, platform: 'android', initData: 'signed', user: { id: 77, first_name: 'Anna' } };

/** An App over a real Session + fake server. `search` is the page's query string, `tg` the Telegram launch data (null = a plain browser with a stored login). */
function boot({ search = '?enter=1', characters = [HERO], tg = null, burst = [FIGHTING] } = {}) {
    const fetchFn = createFakeFetch({ 'POST /api/auth/telegram': { body: { accessToken: 'tok', sessionId: 'sid', isGuest: false } } });
    const { server, session } = makeSession({ characters, burst }, {
        config: resolveConfig({ location: { hostname: 'localhost', origin: 'http://localhost:8090', search } }),
        fetchFn,
    });
    session.reconnector = new Emitter(); // the app listens to its events; the real one needs timers
    const doc = makeFakeDocument();
    useDocument(doc);
    const win = new FakeNode('window');
    win.innerWidth = 800;
    win.innerHeight = 600;
    win.navigator = { userAgent: 'Chrome', maxTouchPoints: 0 };
    win.location = { reload() {} };
    if (tg) win.__tg = tg;
    const worlds = [];
    const app = new App({
        root: new FakeNode('div'), session, win, doc,
        loadGame: async () => ({ createGame: (a) => createGame({ ...a, storage: null }) }),
        loadWorld: async () => ({ startWorld: async () => { const w = { disposed: false, dispose() { this.disposed = true; } }; worlds.push(w); return w; } }),
        log: { warn() {}, error() {}, log() {} },
    });
    let lobbies = 0;
    const showLobby = app._showLobby.bind(app);
    app._showLobby = (...a) => { lobbies++; return showLobby(...a); };
    return { app, server, session, worlds, fetchFn, lobbyShown: () => lobbies };
}

const selects = (server) => server.framesOfType('SelectCharacter');
const visible = (el) => !el.classList.contains('hidden');

describe('?enter=1 with exactly one character', () => {
    it('a stored login enters the character at once: SelectCharacter + Spawned, the lobby never shows', async () => {
        const { app, server, worlds, lobbyShown } = boot();
        await app.start();
        await settle();
        expect(selects(server).map((m) => m.payload)).toEqual([{ characterId: 7 }]);
        expect(server.framesOfType('Spawned').length).toBe(1);
        expect(app.mode).toBe('game');
        expect(app.game.state.selfPlayer.id).toBe(7);
        expect(worlds.length).toBe(1);
        expect(lobbyShown()).toBe(0);
        expect(visible(app.characters.el)).toBe(false);
        expect(visible(app.login.el)).toBe(false);
    });

    it('the Telegram launch does the same after the automatic login', async () => {
        const { app, server, fetchFn, lobbyShown } = boot({ tg: TG });
        await app.start();
        await settle();
        expect(fetchFn.calls.map((c) => c.path)).toEqual(['/api/auth/telegram']);
        expect(selects(server).map((m) => m.payload)).toEqual([{ characterId: 7 }]);
        expect(app.mode).toBe('game');
        expect(lobbyShown()).toBe(0);
    });

    it('the hero the bot made is an orphan that is already fighting: the AutoBattleStatus after Spawned turns Auto-battle on, without a toggle going back', async () => {
        const { app, server } = boot({ tg: TG });
        await app.start();
        await settle();
        const { controls } = app.game.state;
        expect(controls.autoMode).toBe(AutoMode.BATTLE);
        expect(app.game.controllers.autoBattle.isOn()).toBe(true);
        expect(server.framesOfType('SetAutoBattle')).toEqual([]); // the server's word is adopted, not echoed
    });

    it('a refused SelectCharacter falls back to the lobby with the reason', async () => {
        const { app, server, session, lobbyShown } = boot();
        session.on('characterList', () => { server.characters.length = 0; }); // the character is gone by the time it is selected
        await app.start();
        await settle();
        expect(app.mode).toBe('lobby');
        expect(lobbyShown()).toBe(1);
        expect(visible(app.characters.el)).toBe(true);
        expect(visible(app.login.el)).toBe(false);
        expect(app.characters.el.textContent).toContain('character not found');
    });
});

describe('?enter=1 with zero or several characters, or without the flag: the lobby as usual', () => {
    it('no character: the create dialog (Telegram), nothing selected', async () => {
        const { app, server } = boot({ tg: TG, characters: [] });
        await app.start();
        await settle();
        expect(app.mode).toBe('lobby');
        expect(app.characters.isCreateOpen()).toBe(true);
        expect(selects(server)).toEqual([]);
    });

    it('several characters: the lobby, nothing selected', async () => {
        const { app, server } = boot({ characters: [HERO, { id: 8, name: 'Second', level: 2 }] });
        await app.start();
        await settle();
        expect(app.mode).toBe('lobby');
        expect(visible(app.characters.el)).toBe(true);
        expect(selects(server)).toEqual([]);
    });

    it('no flag (a plain open of the Mini App): the lobby even with one character', async () => {
        for (const search of ['', '?enter=0', '?enter=true']) {
            const { app, server } = boot({ search, tg: TG });
            await app.start();
            await settle();
            expect(app.mode).toBe('lobby');
            expect(selects(server)).toEqual([]);
        }
    });
});

describe('?enter=1 runs once per page life', () => {
    it('after a hero was entered, switching character shows the lobby (the flag is not read again)', async () => {
        const { app, server, lobbyShown } = boot({ tg: TG });
        await app.start();
        await settle();
        expect(app.mode).toBe('game');
        app.game.hud.events.emit('switch_character');
        await settle();
        expect(app.mode).toBe('lobby');
        expect(lobbyShown()).toBe(1);
        expect(selects(server).length).toBe(1);
    });

    it('a reconnect that gave up and logged in again shows the lobby, not the hero', async () => {
        const { app, server, session } = boot({ tg: TG });
        await app.start();
        await settle();
        expect(app.mode).toBe('game');
        session.reconnector.emit('gaveUp');
        await settle();
        expect(app.mode).toBe('lobby');
        expect(selects(server).length).toBe(1);
    });

    it('the first list decides, whatever it was: several characters first, one later is still the lobby', async () => {
        const { app, server } = boot({ characters: [HERO, { id: 8, name: 'Second', level: 2 }] });
        await app.start();
        await settle();
        expect(app.mode).toBe('lobby');
        server.characters.pop(); // the account now has exactly one
        await app._switchCharacter(); // lists again
        expect(app.mode).toBe('lobby');
        expect(selects(server)).toEqual([]);
    });
});
