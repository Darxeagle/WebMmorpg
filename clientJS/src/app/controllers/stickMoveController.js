import { Emitter } from '../../core/emitter.js';
import { compassDegrees, serverDegrees, shouldSend, MIN_GAP_MS } from '../../logic/stickMath.js';

// Turns the merged joystick input (the on-screen stick + WASD, fed through setInput) into the MoveDir / StopMove packet
// stream. Port of stick_move_controller.gd.
//
// update(nowMs) runs every frame and is the only thing that talks to the server:
//   - press edge (the vector went from zero to something): TargetingController.beginManualMove() + one MoveDir at once;
//   - while held: the direction is re-sent per stickMath.shouldSend (a turn of >= 6 deg, 400 ms keepalive, never more
//     than 10 Hz). The camera never turns, so the screen vector IS the ground direction (x right = +x east, y down = +y
//     south) and the server compass bearing is its atan2;
//   - release edge: exactly one StopMove.
// The server walks a ~1 s leg per MoveDir and clips it at obstacles; nothing is predicted here.
//
// It stays out of the way of anything the player does by hand while the stick is held (the LATER action wins): when an
// own skill cast or gather channel starts, an attack target is set or an interact begins, it YIELDS: it sends nothing
// more, not even a StopMove on release, until the stick is released and pressed again. It is silent (but still counts as
// held) while the character is Rooted / Feared / Charging / Stunned, where the server would refuse the move anyway - after
// cancelling the attack, which is why a refused press is not sent at all.
//
// Events: 'engaged' / 'released' - the stick went from released to held / back (physical edges, whether or not anything
// is sent). Auto-attack pauses on the first and resumes (after its debounce) on the second.

/** Statuses under which a move is refused by the server (ClaimsMovementControl): nothing is sent. */
export const SILENT_STATUSES = Object.freeze(['Root', 'Fear', 'Charging', 'Stun']);
/**
 * After the release, the stick still "drives" until the character has actually stopped (the MoveStop on its way), but
 * never longer than this: it keeps the move marker from flashing and a ground click out of the way.
 */
export const SETTLE_MS = 500;

export class StickMoveController extends Emitter {
    /**
     * @param {import('../../model/gameState.js').GameState} state
     * @param {import('../../net/commands.js').GameCommands} commands
     * @param {import('./targetingController.js').TargetingController} targeting
     */
    constructor(state, commands, targeting) {
        super();
        this._state = state;
        this._commands = commands;
        this._targeting = targeting;

        // The merged input vector: screen space, +x right, +y down.
        this._active = false;
        this._dx = 0;
        this._dy = 0;

        this._held = false;
        this._yielded = false;
        /** beginManualMove() went out for this press. */
        this._prepared = false;
        /** A MoveDir went out for this press: only then is there anything to stop on release. */
        this._started = false;
        this._sentDeg = 0;
        this._sentMs = -Infinity;
        this._settleDeadline = -Infinity;
        /** The gather channel the press started from; a different one means the player began gathering by hand. */
        this._baseChannelStart = -1;
        /** A hotbar skill (not an auto-attack swing) was cast since the press. */
        this._manualCastSeen = false;

        this._off = state.on('reset_done', () => this.reset());
    }

    /**
     * The merged input for this moment: `active` is whether the stick (or a key) is deflected, `dx` / `dy` the
     * direction (screen space, +x right, +y down; any length, only the angle counts). Cheap; call it on every pointer
     * move / key change. The packets go out from update().
     */
    setInput({ active = true, dx = 0, dy = 0 } = {}) {
        this._active = Boolean(active) && (dx !== 0 || dy !== 0) && Number.isFinite(dx) && Number.isFinite(dy);
        this._dx = this._active ? dx : 0;
        this._dy = this._active ? dy : 0;
    }

    /** Whether the stick is physically held (a yielded or silenced stick still is). */
    isHeld() {
        return this._held;
    }

    /** Whether a held stick gave way to something the player did by hand. */
    hasYielded() {
        return this._yielded;
    }

    /**
     * Forgets everything WITHOUT sending a packet, input included (a new session, a map change, a lost connection, the
     * app lost focus, a window opened): the server's leg ends by itself within a second. Emits 'released' when the stick
     * was held, so whoever paused for it does not wait for an edge that will never come.
     */
    reset() {
        const wasHeld = this._held;
        this._active = false;
        this._dx = 0;
        this._dy = 0;
        this._held = false;
        this._yielded = false;
        this._prepared = false;
        this._started = false;
        this._manualCastSeen = false;
        this._sentMs = -Infinity;
        this._settleDeadline = -Infinity;
        this._state.stickDriving = false;
        if (wasHeld) this.emit('released');
    }

    /**
     * Hook for the local player's own CastStarted: a skill cast by hand while the stick is held wins over the stick. An
     * auto-attack swing does not count (one can still be on its way from before the press, when the server has not yet
     * seen the move that cancels it).
     */
    onOwnCastStarted(templateId) {
        if (this._held && this._state.hotbar.isManualSkill(templateId)) this._manualCastSeen = true;
    }

    update(nowMs) {
        const me = this._state.selfPlayer;
        if (!me) {
            if (this._held || this._state.stickDriving) this.reset();
            return;
        }

        if (this._active && !this._held) this._press(me);
        else if (!this._active && this._held) this._release(nowMs);
        this._updateSettle(nowMs, me);
        if (!this._held || this._yielded) return;
        if (this._isSilenced()) return;

        const dir = { x: this._dx, y: this._dy };
        if (!this._prepared) {
            this._prepared = true;
            this._targeting.beginManualMove();
        }
        if (this._hasOtherAction(me)) {
            this._yielded = true;
            this._refreshDriving();
            return;
        }

        // Until a MoveDir has actually gone out, every try counts as a send for pacing (a dead socket is retried at 10 Hz,
        // not once per frame); the very first try of a press is never held back.
        const deg = compassDegrees(dir);
        const due = !this._started ? nowMs - this._sentMs >= MIN_GAP_MS : shouldSend(this._sentDeg, deg, this._sentMs, nowMs);
        if (due) {
            this._started = this._commands.moveDir(serverDegrees(dir)) || this._started;
            this._sentDeg = deg;
            this._sentMs = nowMs;
        }
    }

    dispose() {
        this._off?.();
        this._off = null;
    }

    _press(me) {
        this._held = true;
        this._yielded = false;
        this._prepared = false;
        this._started = false;
        this._manualCastSeen = false;
        this._sentMs = -Infinity;
        this._settleDeadline = -Infinity;
        this._baseChannelStart = me.channelStart;
        this._refreshDriving();
        this.emit('engaged');
    }

    _release(nowMs) {
        const stop = this._started && !this._yielded && !this._isSilenced();
        this._held = false;
        this._yielded = false;
        this._prepared = false;
        this._started = false;
        this._manualCastSeen = false;
        this._sentMs = -Infinity;
        if (stop) {
            this._commands.stopMove();
            this._settleDeadline = nowMs + SETTLE_MS;
        }
        this._refreshDriving();
        this.emit('released');
    }

    // Anything the player started by hand since the press: a skill cast, a gather channel, an attack target, an interact.
    // (beginManualMove cleared the attack anchor and the interact ring, so whatever is set now is new.)
    _hasOtherAction(me) {
        const t = this._state.targeting;
        return this._manualCastSeen || me.channelStart !== this._baseChannelStart || t.attackTargetId != null || t.hasInteract();
    }

    _isSilenced() {
        return SILENT_STATUSES.some((status) => this._state.buffs.hasStatus(status));
    }

    _updateSettle(nowMs, me) {
        if (this._settleDeadline > -Infinity && (nowMs >= this._settleDeadline || !me.isMoving)) {
            this._settleDeadline = -Infinity;
            this._refreshDriving();
        }
    }

    _refreshDriving() {
        this._state.stickDriving = (this._held && !this._yielded) || this._settleDeadline > -Infinity;
    }
}
