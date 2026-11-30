// One logged-in play session: config + auth + socket + router + commands + clock tied together
// (the non-visual connection half of clientGodot/src/app/session.gd). Models and packet handlers are NOT here: they call
// `session.router.on(type, fn)`; screens call the lobby methods below.
//
// The lobby exchanges (auth / character list / create / select) are request/response over the same socket as everything
// else, so each pairs a RequestSlot with the reply the router resolves it with.
//
// Typical flow:   await session.connectAndListCharacters()  ->  await session.enterGame(characterId)
// Events (Emitter, payload in parentheses):
//   'authResult'(msg)               every AuthResult packet
//   session.botReach                BotReachabilityModel (model/botReachability.js): can the Telegram bot write to this account? Fed here, by AuthResult
//                                   (botReachable, botStartUrl) and the BotReachability packet, because the first AuthResult comes before the game chunk loads
//   'characterList'(characters)     every CharacterList packet
//   'characterSelected'(info)       SelectCharacter succeeded; info = { characterId, mapId, isGuest, isTelegram }. Emitted
//                                   synchronously BEFORE any later packet is dispatched: reset the game state and start the map load here
//   'spawned'(info)                 the Spawned packet was sent (the server now pushes the nearby-entity + inventory burst)
//   'sessionReplaced'(reason)       another login took the character; the server closes the socket next. Do NOT reconnect
//   'sessionRejected'(message)      an AuthResult failure on an already authenticated socket (session expired / revoked)
//   'connectionClosed'(intentional) the socket closed; `intentional` is true after our own close
//   'connectionState'(state)        'idle' | 'connecting' | 'lobby' | 'inGame'

import { Emitter } from '../core/emitter.js';
import { AuthClient } from './authClient.js';
import { Clock } from './clock.js';
import { GameCommands } from './commands.js';
import { resolveConfig } from './config.js';
import { NetworkClient } from './networkClient.js';
import { Reconnector } from './reconnect.js';
import { RequestSlot } from './requestSlot.js';
import { MessageRouter } from './router.js';
import { defaultTimers } from './timers.js';
import { onWake } from './wake.js';
import { intId as wireId, text as wireText } from '../model/read.js';
import { BotReachabilityModel } from '../model/botReachability.js';
import { t } from '../i18n/index.js';

export const CONNECT_TIMEOUT_MS = 10000;

/**
 * Packets that are meaningful without a character in play (plus SessionReplaced, which is about the connection itself).
 * Game packets can arrive while no character is in play (the server creates the actor at SelectCharacter, so nearby spawns may
 * land before the session began; also stragglers after returning to the lobby): they are dropped before the router.
 */
export const LOBBY_PACKETS = new Set(['AuthResult', 'CharacterList', 'CharacterCreateResult', 'CharacterSelectResult', 'SessionReplaced', 'BotReachability']);

export class Session extends Emitter {
    /**
     * Every dependency is injectable (tests): `config` (a resolveConfig result) or `location`/`injected`, `storage`, `fetchFn`,
     * `WebSocketImpl`, `timers`, `now` (local clock), `env` ({window, document} for wake-ups), `log`, `reconnect` (false = no Reconnector).
     */
    constructor({
        config, location = globalThis.location, injected = globalThis.__CONFIG__, storage, fetchFn, WebSocketImpl,
        timers = defaultTimers, now, env = {}, log = console, reconnect = true, maxReconnectAttempts,
    } = {}) {
        super();
        this.config = config || resolveConfig({ location: location || {}, injected });
        this.timers = timers;
        this.log = log;
        this.clock = new Clock(now ? { now } : {});
        this.auth = new AuthClient({ apiBase: this.config.apiBase, storage, fetchFn, timers });
        this.net = new NetworkClient({ WebSocketImpl, clock: this.clock, timers, trace: this.config.traceNet, log });
        this.router = new MessageRouter({ log });
        this.commands = new GameCommands(this.net, this.clock);
        /** Account-level: whether the Telegram bot can write to the player (the in-canvas banner reads it). */
        this.botReach = new BotReachabilityModel();

        /** 'idle' | 'connecting' | 'lobby' (authenticated, no character) | 'inGame'. */
        this.state = 'idle';
        /** A character was selected on the current connection (stays true after an unexpected drop, so the reconnect knows to re-enter). */
        this.inGame = false;
        this.characterId = null;
        this.mapId = '';
        /** An authenticated socket has been up since the last closeConnection(): only then is an unexpected close a dropped session. */
        this.wasConnected = false;
        /** SessionReplaced arrived on this connection: never reconnect. */
        this.replaced = false;

        this._connectGeneration = 0;
        this._authSlot = new RequestSlot();
        this._listSlot = new RequestSlot();
        this._createSlot = new RequestSlot();
        this._selectSlot = new RequestSlot();

        this.net.on('connected', () => this._onConnected());
        this.net.on('message', (msg) => this._onMessage(msg));
        this.net.on('closed', (intentional) => this._onClosed(intentional));
        this._registerLobbyRoutes();
        this._offWake = onWake(env, () => { if (this.net.isOpen()) this.net.pingNow(); });

        /** The reconnect policy (D16); the app listens to its 'start' / 'recovered' / 'gaveUp' events. */
        this.reconnector = reconnect ? new Reconnector({ session: this, timers, env, log, maxAttempts: maxReconnectAttempts }) : null;
    }

    // --- lobby: connect, list, create, select ------------------------------------------------------------------------

    /** Opens the socket and authenticates the ACCOUNT with the stored session. Resolves { ok, error, offline }. */
    async connect() {
        this._closeSocket();
        this.replaced = false;
        this.inGame = false;
        this.characterId = null;
        const generation = ++this._connectGeneration;
        const pending = this._authSlot.begin();
        this._setState('connecting');

        let timer = null;
        if (!this.net.connect(this.config.wsUrl)) {
            this._rejectAll(t('net.could_not_connect'), true);
        } else {
            // A server that never answers (down, firewalled) would otherwise leave the socket CONNECTING for ages.
            timer = this.timers.setTimeout(() => {
                if (generation === this._connectGeneration && this._authSlot.pending) {
                    this._authSlot.reject(t('net.connection_timed_out'), true);
                    this.net.disconnect();
                }
            }, CONNECT_TIMEOUT_MS);
        }

        const res = await pending;
        if (timer !== null) this.timers.clearTimeout(timer);
        if (!res.ok) {
            if (generation === this._connectGeneration) this._setState('idle');
            return { ok: false, error: res.error, offline: Boolean(res.offline) };
        }
        this.wasConnected = true;
        this._setState('lobby');
        return { ok: true, error: '', offline: false };
    }

    /** connect() then the character list. Resolves { ok, characters, error, offline } (`offline` = unreachable, as opposed to rejected). */
    async connectAndListCharacters() {
        const conn = await this.connect();
        if (!conn.ok) return { ok: false, characters: [], error: conn.error, offline: conn.offline };
        const list = await this.requestCharacterList();
        if (!list.ok) return { ok: false, characters: [], error: list.error, offline: Boolean(list.offline) };
        return { ok: true, characters: list.value, error: '', offline: false };
    }

    /** Resolves { ok, value: characters[], error }. */
    requestCharacterList() {
        return this._request(this._listSlot, () => this.net.requestCharacterList());
    }

    /** Resolves { ok, value: the CharacterCreateResult packet {success, message?, character?}, error }. */
    createCharacter(name) {
        return this._request(this._createSlot, () => this.net.createCharacter(name));
    }

    /**
     * SelectCharacter only (no Spawned yet). On success the session is in game and 'characterSelected' has fired.
     * Resolves { ok, characterId, mapId, error }.
     */
    async selectCharacter(characterId) {
        const res = await this._request(this._selectSlot, () => this.net.selectCharacter(characterId));
        if (!res.ok) return { ok: false, characterId: null, mapId: '', error: res.error };
        const msg = res.value;
        if (msg.success !== true) return { ok: false, characterId: null, mapId: '', error: wireText(msg, 'message', t('net.select_failed')) };
        return { ok: true, characterId: this.characterId, mapId: this.mapId, error: '' };
    }

    /**
     * SelectCharacter, then `Spawned`: the server answers with the nearby-entity + inventory/quests/skills burst. The
     * state reset and the map load belong in a 'characterSelected' listener (they run before the first burst packet).
     * Resolves { ok, characterId, mapId, error }.
     */
    async enterGame(characterId) {
        const res = await this.selectCharacter(characterId);
        if (!res.ok) return res;
        this.commands.spawned();
        this.emit('spawned', { characterId: res.characterId, mapId: res.mapId });
        return res;
    }

    /**
     * Deliberate close (logout, going back to the login screen): rejects pending requests, forgets the connection so no
     * reconnect follows, and cancels a running reconnect.
     */
    closeConnection() {
        this.wasConnected = false;
        this._closeSocket();
        this.inGame = false;
        this.characterId = null;
        this.botReach.reset();
        this._setState('idle');
        if (this.reconnector) this.reconnector.cancel();
    }

    dispose() {
        this._offWake();
        if (this.reconnector) this.reconnector.dispose();
        this.closeConnection();
    }

    // --- internals ---------------------------------------------------------------------------------------------------------

    _request(slot, send) {
        const pending = slot.begin();
        if (!send()) slot.reject(t('net.not_connected'), true);
        return pending;
    }

    _setState(state) {
        if (this.state === state) return;
        this.state = state;
        this.emit('connectionState', state);
    }

    /** Closes the socket on purpose and fails whatever was waiting on it. */
    _closeSocket() {
        this.net.disconnect();
        this._rejectAll(t('net.connection_closed'), true);
    }

    _rejectAll(error, offline = false) {
        for (const slot of [this._authSlot, this._listSlot, this._createSlot, this._selectSlot]) slot.reject(error, offline);
    }

    /** The socket is open: authenticate the account if a connect is waiting on it. */
    _onConnected() {
        if (this._authSlot.pending) this.net.authOverWs(this.auth.getAccessToken(), this.auth.getSessionId());
    }

    _onMessage(msg) {
        if (!this.inGame && !LOBBY_PACKETS.has(String(msg.type ?? ''))) return;
        this.router.dispatch(msg);
    }

    _onClosed(intentional) {
        this._rejectAll(t('net.connection_closed'), true);
        if (this.state !== 'idle') this._setState('idle');
        this.emit('connectionClosed', intentional);
    }

    _registerLobbyRoutes() {
        // AuthResult / CharacterCreateResult / CharacterSelectResult keep their fields at the TOP level of the envelope.
        this.router.on('AuthResult', (_payload, msg) => {
            this.botReach.applyAuth(msg);
            this.emit('authResult', msg);
            if (this._authSlot.pending) {
                if (msg.success === true) this._authSlot.resolve();
                else this._authSlot.reject(wireText(msg, 'message', t('net.auth_failed')));
            } else if (msg.success !== true) {
                this.emit('sessionRejected', wireText(msg, 'message', t('net.session_expired')));
            }
        });
        this.router.on('CharacterList', (payload) => {
            const characters = payload && Array.isArray(payload.characters) ? payload.characters : [];
            this.emit('characterList', characters);
            this._listSlot.resolve(characters);
        });
        this.router.on('CharacterCreateResult', (_payload, msg) => this._createSlot.resolve(msg));
        this.router.on('CharacterSelectResult', (_payload, msg) => {
            if (!this._selectSlot.pending) return;
            if (msg.success === true) {
                this.inGame = true;
                this.characterId = wireId(msg.characterId);
                // The server is the source of truth for "which map is this character on".
                this.mapId = wireText(msg, 'mapId', 'dion_world');
                this._setState('inGame');
                this.emit('characterSelected', {
                    characterId: this.characterId, mapId: this.mapId, isGuest: this.auth.isGuest(), isTelegram: this.auth.isTelegram(),
                });
            }
            this._selectSlot.resolve(msg);
        });
        // Account level, answers RequestBotReachability: { reachable }.
        this.router.on('BotReachability', (payload) => this.botReach.applyReachability(payload));
        this.router.on('SessionReplaced', (payload) => {
            this.replaced = true;
            this.emit('sessionReplaced', payload && payload.reason ? String(payload.reason) : '');
        });
    }
}
