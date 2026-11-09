// An in-memory server end of a fake WebSocket, for the net/session/reconnect tests (and any other test that needs a
// connected Session). It plays the lobby script of WebSocketHandler.cs:
//   Auth -> AuthResult, Ping -> Pong, RequestCharacterList -> CharacterList, CreateCharacter -> CharacterCreateResult,
//   SelectCharacter -> CharacterSelectResult, Spawned -> the canned `burst` packets,
//   ReportWriteAccess / RequestBotReachability -> BotReachability (only for an account that has a Telegram identity: `botReachable` set).
// Usage:
//   const server = createFakeServer({ characters: [{ id: 7, name: 'Hero', level: 1 }] });
//   const session = new Session({ config, WebSocketImpl: server.WebSocketImpl, storage, fetchFn, reconnect: false });
//   ... await session.connectAndListCharacters(); server.socket.push({ type: 'PlayerSpawn', payload: {...} });
// Sockets open on a microtask (no timers involved), so fake timers do not have to be advanced to connect.

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

/** The server's per-frame receive buffer (WebSocketHandler.cs): a bigger frame is a protocol violation. */
const SERVER_BUFFER = 8192;

export function createFakeServer(options = {}) {
    const server = {
        /** Accept a stored session? (accessToken, sessionId) -> boolean. Default: any non-empty token. */
        acceptSession: options.acceptSession || ((token) => typeof token === 'string' && token !== ''),
        characters: options.characters || [],
        /** SelectCharacter answers success with this map unless the id is unknown. */
        mapId: options.mapId || 'starter_village',
        /** Server clock = local Date.now() + skew. */
        skew: options.skew || 0,
        now: options.now || (() => Date.now()),
        /**
         * The bot engagement fields of AuthResult (DECISIONS.md D3): `botReachable` true | false | null (undefined = the field is absent, like an old
         * server; null = no Telegram identity, the banner never shows) and `botStartUrl`. ReportWriteAccess{allowed:true} makes the bot reachable when
         * `allowSuffices` (the server's Engagement:AllowSuffices, default true) holds.
         */
        botReachable: options.botReachable,
        botStartUrl: options.botStartUrl,
        /** true = the player blocked the bot: AuthResult.botBlocked and BotReachability.blocked say so (only meaningful next to botReachable false). */
        botBlocked: options.botBlocked === true,
        allowSuffices: options.allowSuffices !== false,
        /** The `allowed` values of the ReportWriteAccess frames, in order. */
        writeAccessReports: [],
        /** Packets pushed after a Spawned frame. */
        burst: options.burst || [],
        /** Refuse connections: the socket closes with 1006 without opening. */
        refuse: Boolean(options.refuse),
        /** Never answer: the socket stays CONNECTING (for the connect timeout). */
        hang: Boolean(options.hang),
        /** Answer nothing but Auth (a request then stays pending until the socket closes). Replies are otherwise SYNCHRONOUS inside send(). */
        mute: Boolean(options.mute),
        /** Answer pings (turn off to test a silent server). */
        answerPings: options.answerPings !== false,
        /** Every FakeSocket ever created, oldest first. */
        sockets: [],
        /** Every parsed client frame across all sockets: { socket, msg }. */
        frames: [],
        /** Frames that were over the server's 8 KB buffer. */
        oversized: [],
        /** The characters created by CreateCharacter frames (names). */
        created: [],
        nextCharacterId: 100,
    };

    class FakeSocket {
        constructor(url) {
            this.url = url;
            this.readyState = CONNECTING;
            this.onopen = null;
            this.onmessage = null;
            this.onerror = null;
            this.onclose = null;
            this.sent = []; // parsed client frames of THIS socket
            this.authenticated = false;
            this.closeInfo = null;
            this.firstFrame = true;
            server.sockets.push(this);
            if (server.hang) return;
            queueMicrotask(() => {
                if (this.readyState !== CONNECTING) return;
                if (server.refuse) {
                    this._finishClose(1006, '');
                    return;
                }
                this.readyState = OPEN;
                if (this.onopen) this.onopen({});
            });
        }

        // --- the client's side of the WebSocket API ---
        send(data) {
            if (this.readyState !== OPEN) throw new Error('fake socket is not open');
            if (Buffer.byteLength(data) > SERVER_BUFFER) {
                server.oversized.push(data);
            }
            const msg = JSON.parse(data);
            this.sent.push(msg);
            server.frames.push({ socket: this, msg });
            this._script(msg);
        }

        close(code = 1000, reason = '') {
            if (this.readyState === CLOSING || this.readyState === CLOSED) return;
            this.readyState = CLOSING;
            queueMicrotask(() => this._finishClose(code, reason));
        }

        // --- the server's side ---
        /** Pushes one packet (an object, serialized like the server does). */
        push(obj) {
            this.pushRaw(JSON.stringify(obj));
        }

        pushRaw(text) {
            if (this.readyState !== OPEN) return;
            if (this.onmessage) this.onmessage({ data: text });
        }

        /** The server closes the connection (kick, restart, network drop with 1006). */
        serverClose(code = 1006, reason = '') {
            this._finishClose(code, reason);
        }

        /** Last client frame of the given type (or undefined). */
        last(type) {
            for (let i = this.sent.length - 1; i >= 0; i--) if (this.sent[i].type === type) return this.sent[i];
            return undefined;
        }

        _finishClose(code, reason) {
            if (this.readyState === CLOSED) return;
            this.readyState = CLOSED;
            this.closeInfo = { code, reason };
            if (this.onclose) this.onclose({ code, reason });
        }

        _pushReachability() {
            if (server.botReachable === undefined || server.botReachable === null) return; // no Telegram identity: not answered
            this.push({ type: 'BotReachability', serverTime: server.serverNow(), payload: { reachable: server.botReachable === true, blocked: server.botReachable === false && server.botBlocked } });
        }

        _script(msg) {
            if (this.firstFrame) {
                this.firstFrame = false;
                if (msg.type !== 'Auth') {
                    this.serverClose(1008, 'auth required');
                    return;
                }
            }
            if (server.mute && msg.type !== 'Auth') return;
            const p = msg.payload || {};
            switch (msg.type) {
                case 'Auth':
                    if (server.acceptSession(p.accessToken, p.sessionId)) {
                        this.authenticated = true;
                        const bot = {};
                        if (server.botReachable !== undefined) bot.botReachable = server.botReachable;
                        if (server.botStartUrl !== undefined) bot.botStartUrl = server.botStartUrl;
                        if (server.botReachable !== undefined) bot.botBlocked = server.botReachable === false && server.botBlocked;
                        this.push({ type: 'AuthResult', success: true, serverTime: server.serverNow(), ...bot });
                    } else {
                        this.push({ type: 'AuthResult', success: false, message: 'invalid session' });
                        this.serverClose(1008, 'invalid session');
                    }
                    break;
                case 'Ping':
                    if (server.answerPings) this.push({ type: 'Pong', serverTime: server.serverNow() });
                    break;
                case 'RequestCharacterList':
                    this.push({ type: 'CharacterList', payload: { characters: server.characters.map((c) => ({ ...c })) } });
                    break;
                case 'CreateCharacter': {
                    const name = String(p.name || '');
                    if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) {
                        this.push({ type: 'CharacterCreateResult', success: false, message: 'invalid name', character: null });
                    } else if (server.characters.some((c) => c.name === name)) {
                        this.push({ type: 'CharacterCreateResult', success: false, message: 'name is already taken', character: null });
                    } else {
                        const character = { id: server.nextCharacterId++, name, level: 1 };
                        server.characters.push(character);
                        server.created.push(name);
                        this.push({ type: 'CharacterCreateResult', success: true, message: null, character });
                    }
                    break;
                }
                case 'SelectCharacter': {
                    const ch = server.characters.find((c) => c.id === p.characterId);
                    if (ch) this.push({ type: 'CharacterSelectResult', success: true, characterId: ch.id, mapId: server.mapId });
                    else this.push({ type: 'CharacterSelectResult', success: false, message: 'character not found' });
                    break;
                }
                case 'Spawned':
                    for (const packet of server.burst) this.push(packet);
                    break;
                case 'ReportWriteAccess':
                    server.writeAccessReports.push(p.allowed);
                    if (p.allowed === true && server.allowSuffices && server.botReachable === false) server.botReachable = true;
                    this._pushReachability();
                    break;
                case 'RequestBotReachability':
                    this._pushReachability();
                    break;
                default:
                    break; // game packets: recorded in `frames`, no automatic answer
            }
        }
    }

    server.serverNow = () => server.now() + server.skew;
    server.WebSocketImpl = FakeSocket;
    /** The most recently created socket. */
    Object.defineProperty(server, 'socket', { get: () => server.sockets[server.sockets.length - 1] });
    /** Client frames of one type across all sockets. */
    server.framesOfType = (type) => server.frames.filter((f) => f.msg.type === type).map((f) => f.msg);
    return server;
}

/** A localStorage-like object backed by a Map (getItem/setItem/removeItem). */
export function createFakeStorage(initial = {}) {
    const data = new Map(Object.entries(initial));
    return {
        getItem: (k) => (data.has(k) ? data.get(k) : null),
        setItem: (k, v) => { data.set(k, String(v)); },
        removeItem: (k) => { data.delete(k); },
        data,
    };
}

/**
 * A fetch stand-in: `routes` maps "POST /api/auth/login" to a function (body, init) -> { status, body } or to a plain
 * { status, body }. Records every call in `calls` ({ url, path, method, body }). A route that throws simulates a network failure.
 */
export function createFakeFetch(routes = {}) {
    const calls = [];
    const fetchFn = async (url, init = {}) => {
        const path = new URL(url).pathname;
        const key = `${init.method || 'GET'} ${path}`;
        const body = init.body ? JSON.parse(init.body) : null;
        calls.push({ url, path, method: init.method, body, headers: init.headers, signal: init.signal });
        const route = routes[key];
        if (!route) return { status: 404, text: async () => JSON.stringify({ message: 'not found' }) };
        const out = typeof route === 'function' ? await route(body, init) : route;
        const text = out.raw !== undefined ? out.raw : out.body === undefined ? '' : JSON.stringify(out.body);
        return { status: out.status ?? 200, text: async () => text };
    };
    fetchFn.calls = calls;
    return fetchFn;
}
