// The screen state machine (port of clientGodot/src/app/app.gd `App`): boot -> automatic Telegram login / stored login /
// login screen -> character list -> new-character dialog -> enter game -> in game; logout, switch character, the guest
// claim flow, the reconnect banner and the "session replaced" case.
//
// This module is the FIRST chunk: it holds the lobby screens only. Everything the game needs (GameState, packet handlers,
// controllers) comes from `loadGame()` (a dynamic import, fetched while the player is on the character list) and the world
// view from `loadWorld()` (`../world/gameWorld.js`, which carries Pixi and the in-canvas interface). Nothing here imports either statically.
//
// Modes: 'boot' | 'login' | 'lobby' | 'game'.
// The world piece's contract: `startWorld({ session, state, canvasHost, config, inputs })` -> `{ dispose(), pause(reason), resume(reason) }`.
// `inputs` = { controllers, viewport, hud }: `hud` is the proxy of app/hudProxy.js; the world builds the real HUD inside its canvas and attaches it.
//
// D21: while the world animates NOTHING of the DOM may overlap the canvas (Telegram's Android WebView hides the canvas under any DOM element).
// The login / character / claim / confirm screens are DOM and are display:none while in game; the connection banner goes to the canvas
// (hud.showBanner) once the world runs; a DOM dialog that must open in game (the guest account link) PAUSES the world while it is open.

import { AuthClient } from '../net/authClient.js';
import * as telegramEnv from '../net/telegramEnv.js';
import { h, setText } from '../ui/dom.js';
import { createConnBanner } from '../ui/connBanner.js';
import { createConfirmDialog } from '../ui/components/confirmDialog.js';
import { createLoginScreen } from '../ui/screens/login.js';
import { createCharacterSelectScreen } from '../ui/screens/characterSelect.js';
import { createGuestClaimDialog } from '../ui/screens/guestClaim.js';
import {
    OFFLINE_TEXT, SESSION_REPLACED_TEXT, RECONNECT_FAILED_TEXT, REGISTERED_TEXT, WORLD_MISSING_TEXT,
    telegramFailureText, connectFailureText, claimDecision, telegramInitDataToUse, directEntryId, safeLocalStorage,
} from './appFlow.js';
import { intId as wireId, text as wireText } from '../model/read.js';

const defaultLoadGame = () => import('./gameModules.js');
const defaultLoadWorld = () => import('../world/gameWorld.js');

export class App {
    /**
     * @param {object} o
     * @param {HTMLElement} o.root          the #app element
     * @param {object} o.session            net/session.js Session
     * @param {Window} [o.win] @param {Document} [o.doc]
     * @param {{ready?: Promise, appReady?: Function, state?: object}} [o.shell] the Telegram shell handle (see telegram/shell.js)
     * @param {Function} [o.loadGame]       () => Promise<{createGame}> (app/gameModules.js)
     * @param {Function} [o.loadWorld]      () => Promise<{startWorld}>
     * @param {object} [o.screens]          injectable lobby parts (tests): login, characters, claim, confirm, banner
     * @param {object} [o.log]
     * @param {object} [o.viewport]         ui/viewport.js createViewport() result; the world view follows its uiScale
     */
    constructor({ root, session, win = globalThis.window, doc = globalThis.document, shell = null, loadGame = defaultLoadGame, loadWorld = defaultLoadWorld, screens = {}, log = console, viewport = null }) {
        this.root = root;
        this.session = session;
        this.win = win;
        this.doc = doc;
        this.shell = shell;
        this.viewport = viewport;
        this.loadGame = loadGame;
        this.loadWorld = loadWorld;
        this.log = log;
        this.mode = 'boot';
        this.game = null; // { state, hud, controllers } once loaded
        this._gamePromise = null;
        this._world = null;
        this._worldGeneration = 0;
        this._lastError = '';
        this._lastOffline = false;
        this._lastCharacters = [];
        /** `?enter=1` (the bot's button) still waits for the first character list of this page life; looked at once, whatever it decides. */
        this._directEntryPending = Boolean(session.config && session.config.enterDirect);
        /** A character was entered at least once in this page life. */
        this._entered = false;

        this.canvasHost = h('div', { id: 'world' });
        // A message for the case that the world cannot start at all (nothing animates then, so a DOM element is fine).
        this.notice = h('div', { class: 'world-notice hidden', role: 'status' });
        this.login = screens.login || createLoginScreen();
        this.characters = screens.characters || createCharacterSelectScreen();
        this.claim = screens.claim || createGuestClaimDialog();
        this.confirm = screens.confirm || createConfirmDialog({ doc });
        this.banner = screens.banner || createConnBanner();
        for (const el of [this.canvasHost, this.notice, this.login.el, this.characters.el, this.claim.el, this.confirm.el, this.banner.el]) {
            root.appendChild(el);
        }
        this._wire();
    }

    // --- start ----------------------------------------------------------------------------------------------------

    /** Runs the start-up decision. Resolves when the first settled screen is up (not when the player is in game). */
    async start() {
        const session = this.session;
        // The first thing on screen is a status line; Telegram's script may take a moment (4 s at most).
        this.login.openStatus('Loading...');
        if (this.shell && this.shell.ready) await this.shell.ready;
        // The first screen (the status line) is up: Telegram may drop its own loading placeholder now.
        if (this.shell && this.shell.appReady) this.shell.appReady();
        const tg = telegramEnv.readTg(this.win);
        const initData = telegramInitDataToUse(session.config, telegramEnv.initData(tg));
        if (initData !== '') {
            await this._startTelegram(initData);
        } else if (session.auth.hasSession()) {
            this.login.openStatus('Connecting...');
            if (!(await this._connectAndList())) {
                // Only a session the server REJECTED is worth forgetting; if it was merely unreachable the stored login is still good.
                if (!this._lastOffline) session.auth.logout();
                this._showLogin(connectFailureText(this._lastError, this._lastOffline));
            }
        } else {
            this._showLogin();
        }
    }

    _wire() {
        const session = this.session;
        const login = this.login.events;
        login.on('login', (email, password) => this._onLogin(email, password));
        login.on('register', (email, password) => this._onRegister(email, password));
        login.on('guest', () => this._onGuest());

        const chars = this.characters.events;
        chars.on('enter', (id) => this._enterGame(id));
        chars.on('create', (name) => this._onCreateCharacter(name));
        chars.on('logout', () => this._logout());

        this.claim.events.on('login', (email, password) => this._onLinkLogin(email, password));
        this.claim.events.on('register', (email, password) => this._onLinkRegister(email, password));
        // The claim dialog is DOM: the running world pauses while it is open.
        this.claim.events.on('opened', () => this._pauseWorld('claim'));
        this.claim.events.on('closed', () => this._resumeWorld('claim'));

        session.on('characterList', (list) => { this._lastCharacters = list; });
        session.on('characterSelected', (info) => this._onCharacterSelected(info));
        session.on('sessionRejected', () => this._showLogin());
        session.on('sessionReplaced', () => this._showLogin(SESSION_REPLACED_TEXT));
        session.on('connectionClosed', () => { if (this.game) this.game.state.closeWindows(); });

        const rc = session.reconnector;
        if (rc) {
            rc.on('start', () => this._showBanner());
            rc.on('cancelled', () => this._hideBanner());
            rc.on('recovered', (res) => this._onRecovered(res));
            rc.on('gaveUp', () => this._onGaveUp());
        }
    }

    // --- screens --------------------------------------------------------------------------------------------------

    /** Back to the login form: forgets the connection (an intentional close nobody reconnects after) and the game view. */
    _showLogin(error = '') {
        this.mode = 'login';
        this.session.closeConnection();
        this._teardownGame();
        this.characters.hide();
        this.claim.close();
        this._hideBanner();
        this.login.openForm();
        this.login.setError(error);
    }

    /**
     * Opens the socket, authenticates, lists the characters and shows the lobby (or, for the bot's `?enter=1`, enters the one character
     * at once). false = failed (see _lastError / _lastOffline).
     */
    async _connectAndList() {
        const res = await this.session.connectAndListCharacters();
        if (!res.ok) {
            this._lastError = res.error;
            this._lastOffline = Boolean(res.offline);
            return false;
        }
        const direct = directEntryId({ flag: this._directEntryPending, entered: this._entered, characters: res.characters });
        this._directEntryPending = false;
        if (direct !== null) {
            this._lastCharacters = res.characters;
            this.login.openStatus('Entering the game...');
            const entered = await this._tryEnter(direct);
            if (entered.ok) return true;
            this._showLobby(res.characters, entered.error); // it did not work: the lobby is the honest place, with the reason
            return true;
        }
        this._showLobby(res.characters);
        return true;
    }

    _showLobby(characters, error = '') {
        this.mode = 'lobby';
        this._teardownGame();
        this.login.hide();
        this.claim.close();
        this._lastCharacters = characters;
        this.characters.setCharacters(characters);
        this.characters.setError(error);
        this.characters.setGuestMode(this.session.auth.isGuest() || this.session.auth.isTelegram());
        this.characters.show();
        // The game chunk loads while the player is choosing.
        this._ensureGame().catch((e) => this.log.warn('game chunk prefetch failed', e));
    }

    // --- the game ---------------------------------------------------------------------------------------------------

    /** Loads the game modules once and assembles the game (`createGame`): state, packet handlers, controllers and the HUD proxy. */
    _ensureGame() {
        if (this.game) return Promise.resolve(this.game);
        if (!this._gamePromise) {
            this._gamePromise = this.loadGame().then((m) => {
                const { state, hud, controllers } = m.createGame({ session: this.session, win: this.win, doc: this.doc, storage: safeLocalStorage(this.win) });
                hud.events.on('logout', () => this._logout());
                hud.events.on('switch_character', () => this._switchCharacter());
                hud.events.on('link_account', () => this.claim.open());
                this.game = { state, hud, controllers };
                return this.game;
            }).catch((e) => {
                this._gamePromise = null;
                throw e;
            });
        }
        return this._gamePromise;
    }

    /** The lobby's "Enter World". */
    async _enterGame(characterId) {
        this.characters.setError('');
        const res = await this._tryEnter(characterId);
        if (!res.ok) this.characters.setError(res.error);
        return res.ok;
    }

    /** The one way into the game (the lobby button and the bot's `?enter=1`): load the game modules, select the character. Resolves { ok, error }. */
    async _tryEnter(characterId) {
        try {
            await this._ensureGame();
        } catch (e) {
            this.log.error('could not load the game', e);
            return { ok: false, error: 'Could not load the game. Check your connection and try again.' };
        }
        const res = await this.session.enterGame(characterId);
        return { ok: res.ok, error: res.ok ? '' : res.error };
    }

    /**
     * SelectCharacter succeeded (also after a reconnect that re-entered). Runs synchronously before the first burst packet is
     * dispatched: reset the state, switch the HUD on and (re)start the world.
     */
    _onCharacterSelected(info) {
        if (!this.game) return;
        const { state, hud } = this.game;
        this._entered = true;
        this.mode = 'game';
        this.login.hide();
        this.characters.hide();
        this._hideBanner();
        state.isGuest = Boolean(info.isGuest);
        state.isTelegram = Boolean(info.isTelegram);
        state.beginSession(info.characterId);
        state.currentMapId = info.mapId; // the server says which map the character is on: the world loads it
        hud.setActive(true);
        this._startWorld();
    }

    /** Stops the world view (the canvas is removed, nothing animates) and hides the HUD: the lobby / login screens take the page again. */
    _teardownGame() {
        this._worldGeneration++;
        this._disposeWorld();
        if (this.game) {
            this.game.hud.setActive(false);
            this.game.state.closeWindows();
            this.game.state.endSession();
        }
    }

    _disposeWorld() {
        if (this._world) {
            try { this._world.dispose(); } catch (e) { this.log.error('world dispose failed', e); }
            this._world = null;
        }
    }

    /** The one place that wires the world piece in: a missing or failing module shows a placeholder, never a crash. */
    async _startWorld() {
        const generation = ++this._worldGeneration;
        this._disposeWorld();
        const { state, hud, controllers } = this.game;
        hud.showNotice('');
        this._showNotice('');
        try {
            const mod = await this.loadWorld();
            if (generation !== this._worldGeneration) return; // left the game, or entered again, meanwhile
            const handle = await mod.startWorld({ session: this.session, state, canvasHost: this.canvasHost, config: this.session.config, inputs: { controllers, viewport: this.viewport, hud } });
            if (generation !== this._worldGeneration) {
                if (handle && handle.dispose) handle.dispose();
                return;
            }
            this._world = handle || null;
            // A reconnect strip shown in the DOM before the canvas existed moves into the canvas now (no DOM above a running world).
            if (this.banner.isShown() && hud.showBanner()) this.banner.hide();
        } catch (e) {
            this.log.error('world not available', e);
            if (generation === this._worldGeneration) this._showNotice(WORLD_MISSING_TEXT);
        }
    }

    _showNotice(text) {
        setText(this.notice, text);
        this.notice.classList.toggle('hidden', !text);
    }

    /** Pause / resume the running world for a DOM overlay that is open (the world counts the reasons). */
    _pauseWorld(reason) {
        if (this._world && this._world.pause) this._world.pause(reason);
    }

    _resumeWorld(reason) {
        if (this._world && this._world.resume) this._world.resume(reason);
    }

    // --- the connection banner: in the canvas while the world runs, DOM otherwise ------------------------------------------------------

    _showBanner() {
        const hud = this.game && this.game.hud;
        if (this.mode === 'game' && hud && hud.showBanner()) return;
        this.banner.show();
    }

    _hideBanner() {
        this.banner.hide();
        const hud = this.game && this.game.hud;
        if (hud) hud.hideBanner();
    }

    async _logout() {
        await this.session.auth.logoutServer();
        this._showLogin();
    }

    async _switchCharacter() {
        if (!(await this._connectAndList())) this._showLogin(connectFailureText(this._lastError, this._lastOffline));
    }

    // --- reconnect --------------------------------------------------------------------------------------------------

    _onRecovered({ reentered }) {
        this._hideBanner();
        if (this.mode === 'game' && !reentered) {
            // The socket is back but the character could not be re-entered: the lobby is the honest place to be.
            this._showLobby(this._lastCharacters, 'Could not return to your character. Choose it again.');
        } else if (this.mode === 'lobby') {
            this._showLobby(this._lastCharacters);
        }
    }

    async _onGaveUp() {
        this._hideBanner();
        // A Mini App still has its launch data: log in as the Telegram user again (a restarted server forgot every session).
        const initData = telegramInitDataToUse(this.session.config, telegramEnv.initData(telegramEnv.readTg(this.win)));
        if (initData !== '') {
            await this._startTelegram(initData);
            return;
        }
        this.session.auth.logout();
        this._showLogin(RECONNECT_FAILED_TEXT);
    }

    // --- Telegram ---------------------------------------------------------------------------------------------------

    /**
     * Automatic login of a Mini App: initData goes to the server (it verifies Telegram's signature), a fresh session replaces any
     * stored one. On failure the plain login screen shows with a short message. A new account has no character: the create
     * dialog opens with the Telegram first name as the suggestion.
     */
    async _startTelegram(initData) {
        this.mode = 'login';
        this._teardownGame();
        this.characters.hide();
        this.login.openStatus('Telegram login...');
        const tgUser = telegramEnv.user(telegramEnv.readTg(this.win));
        const res = await this.session.auth.loginTelegram(initData, telegramEnv.userId(tgUser));
        if (!res.ok) {
            this.log.warn(`Telegram login failed: ${res.error}`);
            // A server without a bot token (503) or an unreachable one must not throw away the login the player already has.
            const keepStored = (res.status === 503 || res.status === 0 || res.offline) && this.session.auth.hasSession();
            if (keepStored && (await this._connectAndList())) return;
            this._showLogin(telegramFailureText(res.status, res.error));
            return;
        }
        if (!(await this._connectAndList())) {
            this._showLogin(connectFailureText(this._lastError, this._lastOffline));
            return;
        }
        if (this._lastCharacters.length === 0) this.characters.openCreate(telegramEnv.suggestedCharacterName(tgUser));
    }

    // --- login / register / guest -----------------------------------------------------------------------------------

    async _onLogin(email, password) {
        this.login.setError('');
        this.login.setBusy(true);
        const res = await this.session.auth.login(email, password);
        if (!res.ok) this.login.setError(res.error);
        else if (await this._completeAuthClaim(res.body)) {
            if (!(await this._connectAndList())) this.login.setError(connectFailureText(this._lastError, this._lastOffline));
        }
        this.login.setBusy(false);
    }

    async _onRegister(email, password) {
        this.login.setError('');
        this.login.setBusy(true);
        const res = await this.session.auth.register(email, password);
        if (!res.ok) this.login.setError(res.error);
        else if (!AuthClient.hasSessionIn(res.body)) {
            // The ordinary non-guest case: the server answers a bare {message: "registered"} with no session.
            this.login.setError(REGISTERED_TEXT);
        } else if (await this._completeAuthClaim(res.body)) {
            if (!(await this._connectAndList())) this.login.setError(connectFailureText(this._lastError, this._lastOffline));
        }
        this.login.setBusy(false);
    }

    async _onGuest() {
        this.login.setError('');
        this.login.setBusy(true);
        const res = await this.session.auth.guestLogin();
        if (!res.ok) this.login.setError(res.error);
        else if (await this._connectAndList()) {
            // A fresh guest always has 0 characters: skip straight to naming one instead of making them click "+".
            if (this._lastCharacters.length === 0) this.characters.openCreate();
        } else {
            this.login.setError(connectFailureText(this._lastError, this._lastOffline));
        }
        this.login.setBusy(false);
    }

    async _onCreateCharacter(name) {
        const chars = this.characters;
        chars.setCreateError('');
        if (name === '') {
            chars.setCreateError('Enter a name');
            return;
        }
        chars.setCreateBusy(true);
        const res = await this.session.createCharacter(name);
        if (!res.ok) {
            chars.setCreateError(res.error);
        } else if (res.value.success !== true) {
            chars.setCreateError(wireText(res.value, 'message', 'Could not create character'));
        } else {
            chars.closeCreate();
            const list = await this.session.requestCharacterList();
            if (list.ok) {
                this._lastCharacters = list.value;
                chars.setCharacters(list.value);
            }
        }
        chars.setCreateBusy(false);
    }

    // --- guest account claim ----------------------------------------------------------------------------------------

    /**
     * Shared by every place that receives a claim-bearing result (a login/register made while the CURRENTLY stored session is a
     * guest's). "switched": the server changed nothing, the guest account (with N characters) would be left behind: confirm first;
     * if declined do nothing at all (no save, the guest session stays usable). If confirmed: invalidate the guest session while its
     * tokens are still stored, save the new session and reload the page so all in-memory state starts clean.
     * Any other outcome ("merged", or none): safe to adopt at once. Returns true if the caller should go on with the new session.
     */
    async _completeAuthClaim(body) {
        const decision = claimDecision(AuthClient.claimInfo(body));
        if (decision.confirm) {
            if (!(await this.confirm.ask(decision.confirmText, 'Continue'))) return false;
            await this.session.auth.logoutServer();
            this.session.auth.saveTokens(body);
            this.win.location.reload();
            return true;
        }
        this.session.auth.saveTokens(body);
        return true;
    }

    async _onLinkLogin(email, password) {
        this.claim.setError('');
        this.claim.setBusy(true);
        await this._finishAccountLink(await this.session.auth.login(email, password));
        this.claim.setBusy(false);
    }

    async _onLinkRegister(email, password) {
        this.claim.setError('');
        this.claim.setBusy(true);
        const res = await this.session.auth.register(email, password);
        if (res.ok && !AuthClient.hasSessionIn(res.body)) this.claim.setError('Registered, but the guest could not be linked. Log in instead.');
        else await this._finishAccountLink(res);
        this.claim.setBusy(false);
    }

    /** The in-game continuation of a claim: "merged" restarts the SAME character in place (connect, list, enter). */
    async _finishAccountLink(res) {
        if (!res.ok) {
            this.claim.setError(res.error);
            return;
        }
        const outcome = AuthClient.claimInfo(res.body).outcome;
        if (!(await this._completeAuthClaim(res.body))) return; // declined a switch: stay exactly as-is
        if (outcome === 'switched') return; // the page is reloading
        this.claim.close();
        const state = this.game && this.game.state;
        const characterId = state && state.selfPlayer ? state.selfPlayer.id : null;
        if ((await this._connectAndList()) && characterId !== null) await this._enterGame(wireId(characterId));
    }
}
