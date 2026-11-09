// Reconnect policy (D16; port of the loop in clientGodot/src/app/app.gd `_on_connection_closed`).
//
// There is no Resume packet: a reconnect is a NEW socket + Auth with the stored token + character list, and, if the
// player was in game, SelectCharacter(sameId) + Spawned (session.enterGame): the server re-attaches the live actor.
// Up to 8 attempts, waiting min(attempt, 8) seconds before each. A page waking up (`visibilitychange` to visible or
// `online`) cuts the current wait short. SessionReplaced stops everything: reconnecting would take the character back
// from the newer login and the two clients would fight over it.
//
// Events (Emitter): 'start', 'attempt'(n), 'recovered'({reentered}), 'gaveUp', 'cancelled'.
//   'gaveUp' is the app's cue: Telegram -> log in again with initData; otherwise forget the session and show the login
//   screen ("Failed to restore the connection. Please log in again.").
// While `active` is true the app shows its "reconnecting" banner.

import { Emitter } from '../core/emitter.js';
import { defaultTimers } from './timers.js';
import { onWake } from './wake.js';

export const MAX_RECONNECT_ATTEMPTS = 8;
export const MAX_DELAY_SEC = 8;

/** Seconds to wait before attempt `n` (1-based): n, capped at 8. */
export function reconnectDelaySec(attempt) {
    return Math.min(attempt, MAX_DELAY_SEC);
}

export class Reconnector extends Emitter {
    /** @param {{session: object, timers?: object, env?: object, maxAttempts?: number, log?: object}} opts */
    constructor({ session, timers = defaultTimers, env = {}, maxAttempts = MAX_RECONNECT_ATTEMPTS, log = console }) {
        super();
        this.session = session;
        this.timers = timers;
        this.maxAttempts = maxAttempts;
        this.log = log;
        /** True from the first drop until recovered / given up / cancelled. */
        this.active = false;
        this.attempt = 0;
        this._cancelled = false;
        this._wakeWait = null;
        this._offs = [
            session.on('connectionClosed', (intentional) => this._onClosed(intentional)),
            session.on('sessionReplaced', () => this.cancel()),
            onWake(env, () => this._onWake()),
        ];
    }

    dispose() {
        for (const off of this._offs) off();
        this._offs = [];
        this.cancel();
    }

    /** Stops a running reconnect (the player logged out, or the session was replaced). */
    cancel() {
        if (!this.active) return;
        this._cancelled = true;
        this._onWake();
    }

    _onClosed(intentional) {
        const s = this.session;
        // Only an unexpected drop of a session that was up is worth reconnecting; a failed FIRST connect just reports its error.
        if (intentional || this.active || !s.wasConnected || s.replaced) return;
        const characterId = s.inGame && s.characterId !== null ? s.characterId : null;
        this._run(characterId).catch((err) => {
            this.log.error('Reconnector: unexpected failure', err);
            this.active = false;
        });
    }

    _onWake() {
        if (this._wakeWait) this._wakeWait();
    }

    _wait(ms) {
        return new Promise((resolve) => {
            let timer = null;
            // Whoever fires first (the timer or a wake-up), the other is released.
            const done = () => {
                this.timers.clearTimeout(timer);
                this._wakeWait = null;
                resolve();
            };
            timer = this.timers.setTimeout(done, ms);
            this._wakeWait = done;
        });
    }

    async _run(characterId) {
        this.active = true;
        this._cancelled = false;
        this.attempt = 0;
        this.emit('start');
        const s = this.session;

        for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
            this.attempt = attempt;
            this.emit('attempt', attempt);
            await this._wait(reconnectDelaySec(attempt) * 1000);
            if (this._stopped()) return;

            const res = await s.connectAndListCharacters();
            if (this._stopped()) return;
            if (res.ok) {
                let reentered = false;
                if (characterId !== null) {
                    const entered = await s.enterGame(characterId);
                    reentered = entered.ok;
                }
                if (this._stopped()) return;
                this.active = false;
                this.emit('recovered', { reentered });
                return;
            }
            this.log.warn(`reconnect attempt ${attempt} failed: ${res.error}`);
        }

        this.active = false;
        this.emit('gaveUp');
    }

    /** Cancelled by cancel()/SessionReplaced, or the app closed the connection on purpose (logout) while we waited. */
    _stopped() {
        if (this._cancelled || this.session.replaced || !this.session.wasConnected) {
            this.active = false;
            this.emit('cancelled');
            return true;
        }
        return false;
    }
}
