// The /ws connection: a WebSocket wrapper that parses the JSON envelope { type, serverTime, payload } and emits it
// (port of clientGodot/src/net/network_client.gd). Uses the GLOBAL WebSocket unless a constructor is injected.
//
// Events (Emitter): 'connected', 'message'(msg), 'closed'(intentional).
//   `intentional` is true for our own disconnect() (logout, character switch, a retry), so the owner only reconnects
//   after an unexpected drop (network blip, server-side kick).
// send() returns false instead of throwing when the socket is not open or the frame would not fit the server's buffer.

import { Emitter } from '../core/emitter.js';
import { Clock } from './clock.js';
import { defaultTimers } from './timers.js';
import { MAX_FRAME_BYTES, frameFits, stripNulls } from './wire.js';

export const PING_INTERVAL_MS = 3000;
const OPEN = 1; // WebSocket.OPEN
/** How many unanswered pings are remembered to time the round trip of the next Pong. */
const MAX_PENDING_PINGS = 8;

export class NetworkClient extends Emitter {
    /**
     * @param {{WebSocketImpl?: Function, clock?: Clock, timers?: object, pingIntervalMs?: number, trace?: boolean, log?: object}} [opts]
     */
    constructor({ WebSocketImpl, clock, timers = defaultTimers, pingIntervalMs = PING_INTERVAL_MS, trace = false, log = console } = {}) {
        super();
        this._WebSocket = WebSocketImpl || null;
        this.clock = clock || new Clock();
        this.timers = timers;
        this.pingIntervalMs = pingIntervalMs;
        this.trace = trace;
        this.log = log;
        this.url = '';
        this._socket = null;
        this._wasOpen = false;
        this._intentionalClose = false;
        this._pingTimer = null;
        this._pingSentAt = []; // local send times of unanswered pings (Pongs come back in order)
    }

    isOpen() {
        return this._socket !== null && this._socket.readyState === OPEN;
    }

    /** Opens `url` (a previous socket is dropped silently). A constructor that throws surfaces as an unexpected close. */
    connect(url) {
        if (url) this.url = url;
        this._dropSocket();
        this._intentionalClose = false;
        this._wasOpen = false;

        const Impl = this._WebSocket || globalThis.WebSocket;
        let ws;
        try {
            ws = new Impl(this.url);
        } catch (err) {
            this.log.warn(`NetworkClient: cannot open ${this.url}: ${err && err.message}`);
            // Surface it like a refused connection would: the owner's reconnect logic treats both the same way.
            queueMicrotask(() => this.emit('closed', false));
            return false;
        }
        this._socket = ws;
        ws.onopen = () => {
            if (this._socket !== ws) return;
            this._wasOpen = true;
            this.emit('connected');
        };
        ws.onmessage = (ev) => {
            if (this._socket !== ws) return;
            this._handleFrame(ev && ev.data);
        };
        ws.onerror = () => { /* a close always follows; nothing to add */ };
        ws.onclose = (ev) => {
            if (this._socket !== ws) return;
            this._socket = null;
            this._stopPing();
            if (this.trace) this.log.log(`[net] closed (code=${ev && ev.code}, intentional=${this._intentionalClose})`);
            this.emit('closed', this._intentionalClose);
        };
        return true;
    }

    /** Deliberate disconnect: the close is marked intentional so the owner does not treat it as a dropped session. */
    disconnect() {
        this._intentionalClose = true;
        this._stopPing();
        if (this._socket !== null) {
            try { this._socket.close(1000, 'client closing'); } catch { /* already closing */ }
            // onclose emits 'closed' exactly once.
        }
    }

    /** Test hook: drops the connection like a network blip would (NOT intentional). */
    simulateDrop() {
        if (this._socket !== null) {
            try { this._socket.close(4000, 'simulated drop'); } catch { /* ignore */ }
        }
    }

    /** Sends one envelope object. Returns false when the socket is not open or the frame is too big for the server (>= 8 KB). */
    send(obj) {
        if (!this.isOpen()) return false;
        const frame = JSON.stringify(obj);
        if (!frameFits(frame)) {
            this.log.warn(`NetworkClient: dropped a ${obj && obj.type} frame (over ${MAX_FRAME_BYTES} bytes)`);
            return false;
        }
        // The Auth payload is the session token: never trace it.
        if (this.trace && obj.type !== 'Ping') this.log.log(`[net] -> ${obj.type} ${obj.payload === undefined || obj.type === 'Auth' ? '' : JSON.stringify(obj.payload)}`);
        try {
            this._socket.send(frame);
        } catch {
            return false;
        }
        return true;
    }

    // --- lobby/account packets (no clientTime, like Godot) -----------------------------------------------------------

    authOverWs(accessToken, sessionId) {
        return this.send({ type: 'Auth', payload: { accessToken, sessionId } });
    }

    requestCharacterList() {
        return this.send({ type: 'RequestCharacterList' });
    }

    createCharacter(name) {
        return this.send({ type: 'CreateCharacter', payload: { name } });
    }

    selectCharacter(characterId) {
        return this.send({ type: 'SelectCharacter', payload: { characterId: Math.trunc(Number(characterId)) || 0 } });
    }

    /** One Ping now (also used when a backgrounded page wakes up: a dead socket then fails fast or closes). */
    pingNow() {
        // Recorded BEFORE sending: the answer to this ping must find its send time.
        this._pingSentAt.push(this.clock.localNow());
        if (this._pingSentAt.length > MAX_PENDING_PINGS) this._pingSentAt.shift();
        if (this.send({ type: 'Ping', clientTime: this.clock.now() })) return true;
        this._pingSentAt.pop();
        return false;
    }

    // --- internals -------------------------------------------------------------------------------------------------

    _handleFrame(data) {
        if (typeof data !== 'string') return;
        let msg;
        try {
            msg = JSON.parse(data);
        } catch {
            return;
        }
        if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return;
        stripNulls(msg);
        const type = String(msg.type ?? '');
        if (this.trace && type !== 'Pong') this.log.log(`[net] <- ${type}`);
        if (type === 'Pong' && msg.serverTime !== undefined) {
            const sentAt = this._pingSentAt.shift();
            const rtt = sentAt === undefined ? Infinity : this.clock.localNow() - sentAt;
            this.clock.addSample(msg.serverTime, rtt);
        } else if (type === 'AuthResult' && msg.success === true) {
            // A new authenticated connection starts its clock from scratch; pinging starts only after a successful auth.
            this.clock.reset();
            if (msg.serverTime !== undefined) this.clock.syncToServer(msg.serverTime);
            this._startPing();
        }
        this.emit('message', msg);
    }

    _startPing() {
        this._stopPing();
        this._pingTimer = this.timers.setInterval(() => this.pingNow(), this.pingIntervalMs);
    }

    _stopPing() {
        if (this._pingTimer !== null) {
            this.timers.clearInterval(this._pingTimer);
            this._pingTimer = null;
        }
        this._pingSentAt.length = 0;
    }

    /** Detaches and closes the current socket without emitting anything. */
    _dropSocket() {
        const ws = this._socket;
        this._socket = null;
        this._stopPing();
        if (ws !== null) {
            ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
            try { ws.close(); } catch { /* ignore */ }
        }
    }
}
