import { Emitter } from '../../core/emitter.js';
import { clearTarget } from '../handlers/shared.js';

// Selection / interaction targeting actions: the part that decides what a click does to the TargetingState AND tells the
// server about it (attack start/stop, gather stop). The state itself (and its change events) lives in TargetingState.
// Port of targeting_controller.gd.
//
// Event: 'manual_move_started' - the player (or the stick) is about to walk somewhere by hand: see beginManualMove.
export class TargetingController extends Emitter {
    /** @param {import('../../model/gameState.js').GameState} state  @param {import('../../net/commands.js').GameCommands} commands */
    constructor(state, commands) {
        super();
        this._state = state;
        this._commands = commands;
    }

    /**
     * Right-click select + auto-attack. The server owns approach/cast/repeat, so this is a single-shot intent;
     * retargeting is handled server-side too (a fresh AttackStart replaces the old intent). Re-clicking the SAME target
     * we are already attacking is a no-op, otherwise it would cancel and restart the cast every time.
     * `force` (Ctrl/Shift) is honored server-side for a working Civilian and for a player that is not already
     * Flagged/PK; it is sent unconditionally and the server silently no-ops anything else.
     * `resend` skips that dedup for a caller that KNOWS the server dropped the attack (Auto-attack after a stick walk or
     * a skill cast by hand): the client's attack anchor is cleared on every own CastInterrupted, so it is not proof of
     * anything either way.
     * Returns false only when the AttackStart could not be sent (socket down): the anchor is then left unset so it is
     * not mistaken for a running attack.
     */
    setTarget(id, force = false, resend = false) {
        const t = this._state.targeting;
        // Remembered even when the dedup below returns: re-clicking the same already-attacked target with a different
        // force value should still update what a later hotbar skill press reads.
        t.targetForce = force;
        if (t.isAttacking(id) && !resend) return true;
        t.setTarget(id, true, force);
        t.clearInteract(); // combat and interaction targets are mutually exclusive
        if (this._commands.attackStart(id, force)) return true;
        t.clearAttackTarget();
        return false;
    }

    /**
     * Stops the running swing but keeps the selection (clearTarget drops both). The attack anchor goes with it, so the
     * next setTarget on the same monster sends AttackStart again.
     */
    stopAttack() {
        this._state.targeting.clearAttackTarget();
        return this._commands.attackStop();
    }

    /**
     * What every hand-driven walk does first, whichever input drives it (a ground right-click, the joystick): the server
     * cancels the attack by itself when the move arrives, but a gather channel is stopped defensively, the interaction
     * ring goes (the walk abandons whatever was being approached) and the attack anchor is forgotten right away instead
     * of whenever the server's CastInterrupted comes back. The selection stays: walking away does not deselect.
     */
    beginManualMove() {
        this._commands.gatherStop();
        this._state.targeting.clearInteract();
        this._state.targeting.clearAttackTarget();
        this.emit('manual_move_started');
    }

    /**
     * Left-click select-only: highlights the target (the same selection the hotbar's target skills read) without ever
     * starting an auto-attack. Stops a running swing when switching away, so the highlighted target and the server's
     * actual swing target never silently diverge.
     */
    selectTarget(id) {
        const t = this._state.targeting;
        if (t.targetId === id) return;
        if (t.hasTarget()) this._commands.attackStop();
        t.setTarget(id, false, false);
        t.clearInteract();
    }

    /** Drops the selection AND tells the server (the same cleanup the packet handlers use, see handlers/shared.js). */
    clearTarget() {
        clearTarget(this._state, this._commands);
    }

    /** The ring on whichever npc / ground item / resource node was just acted on. Purely a local UI cursor. */
    setInteract(kind, id) {
        this._state.targeting.setInteract(kind, id);
    }

    clearInteract() {
        this._state.targeting.clearInteract();
    }

    /**
     * Our own cast stopped for any reason (auto-attack is a real cast too): the selection survives, but the attack
     * dedup anchor must go or a re-click on the same target would never resend AttackStart.
     */
    onOwnCastStopped() {
        this._state.targeting.clearAttackTarget();
    }
}
