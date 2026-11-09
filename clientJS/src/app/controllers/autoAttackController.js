import { AutoMode } from '../../model/controlSettings.js';
import { Status } from '../../model/autopilotState.js';
import { pick, isValidHostile } from '../../logic/targetPicker.js';

// Auto-attack: with no stick held and no walk by hand under way, the character attacks a nearby monster by itself (either control scheme). It runs HERE, on the
// client, because it is "stand-to-fight": walk by hand, let go, and a moment later the character fights what is around
// it. (Auto-battle is not here: it is a driver on the server, switched by the Auto-battle link. What a mode is CALLED
// and how it is stored is controlSettings.MODES.) Port of auto_attack_controller.gd.
//
// What it does, and does not do:
//   - It fights through the server's own pursue-and-swing: engaging is ONE AttackStart (via
//     TargetingController.setTarget, so there is no second selection state). It never sends MoveRequest / MoveDir - the
//     walking is the server's.
//   - While the stick is held it sends nothing; 250 ms after the release it fights again.
//   - It owns an attack only when IT sent the AttackStart. Switching the mode off sends
//     AttackStop for an owned attack and leaves a fight the player started (a right-click) alone; such a fight is
//     ADOPTED (tracked, never stopped by us). A manual attack on something that is not a monster (a player, a forced
//     civilian) is respected too: it pauses for it.
//   - Casts by hand are respected: a hotbar skill pauses it until the cast ends (and re-sends the attack after it, the
//     server drops the attack when ANY skill is pressed), a gather channel pauses it, a walk by hand (a ground
//     right-click, an interaction approach) pauses it. Open windows do NOT pause it. It never casts a skill itself.
//   - It is dormant unless the effective mode is ATTACK (ControlSettings.effectiveAutoMode): Auto-battle, which is the
//     server's, is none of its business, and switching to it from an owned Auto-attack fight ends that fight
//     with an AttackStop (before the server hears of Auto-battle: see createControllers for the ordering contract).
//
// Why it never re-sends AttackStart "because the attack seems to have stopped": the client clears its attack anchor on
// EVERY own CastInterrupted - including the "cancelled" the server publishes when our own AttackStart replaces the
// previous swing and the "cooldown" an auto-attack publishes while its repeat is queued - so "not attacking" is true
// all the time, and re-sending on it would be a self-sustaining loop of ghost AttackStarts. It re-sends only on an
// explicit transition: the stick released, a skill cast by hand finished, the target changed, or the watchdog fired.
//
// Server rejections are silent (dead / unknown / unattackable target: no packet at all), hence the watchdog: no own
// CastStarted within a couple of seconds of engaging (the clock is held while the character is walking, the server's
// pursuit) -> one retry, then the target is blacklisted for a few seconds (NPC ids are reused on respawn).
//
// Death, a map change and a lost connection need no hook of their own: a map change clears the selection (so reconcile
// drops the fight), a respawn far away is the range cancel, a closed socket stops tick() and the new world entry resets
// everything (_onSessionReset).
//
// All times are SERVER-clock ms (the clock every model interpolates on), so castEnd / channelEnd compare directly.

/** Every tunable of Auto-attack, in one place. Times in ms, distances in server px. */
export const TUNING = Object.freeze({
    // NEW targets come from this far around the player; one being fought is cancelled beyond cancelRadius.
    engageRadius: 200,
    cancelRadius: 350,
    // Fights this long after the stick is released.
    resumeMs: 250,
    // Between any two commands it sends.
    minCommandGapMs: 250,
    // Between two AttackStarts for the same target.
    attackResendGapMs: 1000,
    // Engaged, no own CastStarted yet (the character standing still): one retry, then blacklist.
    ackTimeoutMs: 2500,
    // An acknowledged fight in which no swing started for this long while the character stands: a dead attack.
    livenessMs: 6000,
    blacklistMs: 5000,
    // How long a monster that hit us stays a retaliation candidate.
    attackerMemoryMs: 8000,
    // After a skill cast by hand ends the attack is re-sent this much later.
    castResumeMarginMs: 150,
    // A walk by hand (beginManualMove) is assumed to be under way this long before the MoveStart arrives.
    walkHoldMs: 600,
    // So is the approach to something the player just tapped to interact with (loot, a node, an NPC).
    interactHoldMs: 1500,
});

export class AutoAttackController {
    /**
     * @param {import('../../model/gameState.js').GameState} state
     * @param {import('../../net/commands.js').GameCommands} commands
     * @param {import('./targetingController.js').TargetingController} targeting
     * @param {{now: () => number}} clock the server clock: the time of events that carry none of their own
     */
    constructor(state, commands, targeting, clock) {
        this._state = state;
        this._commands = commands;
        this._targeting = targeting;
        this._clock = clock;

        /** The effective mode last synced from ControlSettings: ATTACK, or OFF for everything else. */
        this._mode = AutoMode.OFF;

        // --- the player's hands
        /** The stick is held (setManualInput). */
        this._manual = false;
        this._resumeAt = -Infinity;
        this._walkHoldUntil = -Infinity;
        /** The gather channel that a hand-driven walk cancelled (its end time lingers on the model). */
        this._deadChannelEnd = -1;
        /** A manual attack on something Auto-attack does not fight (a player, a forced civilian): since when, and which. */
        this._foreignId = null;
        this._foreignSince = 0;
        this._lastCastMs = -Infinity;

        // --- the fight
        this._target = null;
        /** We sent the AttackStart that is running (as opposed to a fight the player started and we adopted). */
        this._owns = false;
        /** An attack on _target is believed to be running on the server. */
        this._live = false;
        /** An own CastStarted was seen since the last engage. */
        this._acked = false;
        this._retries = 0;
        this._deadline = Infinity;
        this._lastCmd = -Infinity;
        this._attackSent = new Map(); // id -> ms of our last AttackStart for it
        this._blacklist = new Map(); // id -> ms until which it is off limits
        this._attackers = new Map(); // id -> ms of its last hit on us

        /** A cast by hand is being waited out until then. */
        this._busyUntil = -Infinity;

        this._offs = [
            state.controls.on('changed', () => this._syncMode()),
            state.on('reset_done', () => this._onSessionReset()),
            targeting.on('manual_move_started', () => this._onManualMoveStarted()),
            state.targeting.on('interact_changed', () => this._onInteractChanged()),
            state.on('combat_hit', (attackerId, targetId) => this.onHit(attackerId, targetId)),
            state.on('own_cast_started', (skillId, castStart, castEnd) => this.onOwnCastStarted(skillId, castStart, castEnd)),
            state.on('own_cast_interrupted', (skillId) => this.onOwnCastInterrupted(skillId)),
        ];
    }

    dispose() {
        for (const off of this._offs) off();
        this._offs = [];
    }

    // --- queries (tests, HUD) ------------------------------------------------------------------------------------

    /** ATTACK while Auto-attack is running, OFF otherwise (AutoMode). */
    mode() {
        return this._mode;
    }

    /** The monster being fought (or about to be), or null. */
    targetId() {
        return this._target;
    }

    /** Whether the running attack is one this controller started. */
    ownsAttack() {
        return this._owns && this._live;
    }

    // --- ticking -------------------------------------------------------------------------------------------------

    /** Called ~5 times a second with server-clock ms. */
    tick(nowMs) {
        this._syncMode();
        if (this._mode === AutoMode.OFF) return;
        const me = this._state.selfPlayer;
        if (!me || !this._commands.isOpen()) return;
        this._prune(nowMs);
        const pos = me.positionAt(nowMs);
        this._reconcile(nowMs);

        if (this._manual || nowMs < this._resumeAt) {
            this._status(Status.PAUSED, 'moving');
            return;
        }
        const why = this._busyReason(nowMs, me);
        if (why !== '') {
            this._status(Status.PAUSED, why);
            return;
        }

        if (this._target !== null && this._live) {
            if (this._keepFighting(nowMs, me, pos)) return;
        }
        this._findAndEngage(nowMs, pos);
    }

    // --- what the rest of the client tells us --------------------------------------------------------------------

    /**
     * The stick went down / up (the stick controller's 'engaged' / 'released'). While it is down nothing is sent: its
     * move cancels the server-side attack, and a debounce after the release lets the character settle before the next
     * fight.
     */
    setManualInput(active, nowMs) {
        if (active === this._manual) return;
        this._manual = active;
        if (active) {
            this._loseAttack();
            return;
        }
        this._resumeAt = this._now(nowMs) + TUNING.resumeMs;
    }

    /** CastStarted of the local player. `castEnd` is the packet's server-clock time. */
    onOwnCastStarted(skillId, _castStart, castEnd, nowMs) {
        if (this._mode === AutoMode.OFF) return;
        const now = this._now(nowMs);
        this._lastCastMs = now;
        if (!this._state.hotbar.isManualSkill(skillId)) {
            // A swing began: the server is attacking.
            this._acked = true;
            this._retries = 0;
            if (this._live) this._deadline = now + TUNING.livenessMs;
            return;
        }
        // A skill the player cast. The server dropped the attack when it was pressed: wait out the cast, then re-send.
        this._loseAttack();
        this._busyUntil = Math.max(now, castEnd) + TUNING.castResumeMarginMs;
    }

    /**
     * CastInterrupted of the local player. Only a SKILL's interrupt means anything: an auto-attack's (the "cooldown"
     * while its repeat is queued, the "cancelled" of a swing being replaced) is churn and never a reason to send
     * anything.
     */
    onOwnCastInterrupted(skillId, nowMs) {
        if (this._mode === AutoMode.OFF || !this._state.hotbar.isManualSkill(skillId)) return;
        // Refused or cut short: either way it is over, and the attack is gone with it (CastSkillStart cancelled it first).
        this._loseAttack();
        this._busyUntil = this._now(nowMs) + TUNING.castResumeMarginMs;
    }

    /**
     * CombatHit. Only remembers who hit us: a kill is handled by the NEXT tick, because the hit handler's clearTarget()
     * has just sent AttackStop and the NpcDespawn is still on its way.
     */
    onHit(attackerId, targetId, nowMs) {
        const me = this._state.selfPlayer;
        if (this._mode === AutoMode.OFF || !me || targetId !== me.id || attackerId >= 0) return;
        this._attackers.set(attackerId, this._now(nowMs));
    }

    // --- mode ----------------------------------------------------------------------------------------------------

    // Follows ControlSettings (also on its 'changed', so switching off stops an owned attack at once, not on the next
    // tick). Anything but ATTACK is inactive here: Auto-battle is the server's.
    _syncMode() {
        const newMode = this._state.controls.effectiveAutoMode() === AutoMode.ATTACK ? AutoMode.ATTACK : AutoMode.OFF;
        if (newMode === this._mode) return;
        if (this.ownsAttack()) this._targeting.stopAttack();
        this._forget();
        this._clearMemory();
        this._mode = newMode;
        if (newMode === AutoMode.OFF) {
            this._state.autopilot.clearIf(AutoMode.ATTACK);
            return;
        }
        this._resumeAt = -Infinity;
        this._status(Status.IDLE);
    }

    _onSessionReset() {
        this._forget();
        this._clearMemory();
        this._manual = false;
        this._walkHoldUntil = -Infinity;
    }

    // The player walked by hand (a ground right-click, the stick, ...): the server cancelled the attack and the gather.
    _onManualMoveStarted() {
        if (this._mode === AutoMode.OFF) return;
        this._loseAttack();
        this._walkHoldUntil = this._now() + TUNING.walkHoldMs;
        if (this._state.selfPlayer) this._deadChannelEnd = this._state.selfPlayer.channelEnd;
    }

    // The player tapped loot, a node or an NPC to interact with: the server is about to walk the character there, and
    // the MoveStart takes a round trip to arrive. Leave the character alone meanwhile, or the next AttackStart would
    // cancel it.
    _onInteractChanged() {
        if (this._mode !== AutoMode.OFF && this._state.targeting.hasInteract()) {
            this._loseAttack();
            this._walkHoldUntil = Math.max(this._walkHoldUntil, this._now() + TUNING.interactHoldMs);
        }
    }

    // --- gating --------------------------------------------------------------------------------------------------

    // Why the player's hands are on the character right now ('' when they are not).
    _busyReason(now, me) {
        if (me.channelEnd > now && me.channelEnd !== this._deadChannelEnd) return 'gathering';
        if (now < this._busyUntil) return 'casting';
        if (now < this._walkHoldUntil) return 'moving';
        // Walking while no attack of ours is running: a click-walk, an interaction approach, a stick stop on its way.
        if (me.isMoving && !this._live) return 'moving';
        if (this._foreignId !== null && now - Math.max(this._foreignSince, this._lastCastMs) < TUNING.livenessMs) return 'manual attack';
        return '';
    }

    // Brings our idea of the fight in line with what the player did to the shared selection: a selection that moved
    // away from our target (a kill's clearTarget, a click, a tap on the ground) ends it with no packets - whoever
    // changed it already sent what was needed - and a manual attack on a monster is adopted.
    _reconcile(now) {
        const t = this._state.targeting;
        if (this._target !== null && t.targetId !== this._target) this._forget();

        const anchorId = t.attackTargetId;
        if (anchorId === null || anchorId === this._target) {
            this._foreignId = null;
            return;
        }
        if (this._target === null && anchorId === t.targetId && isValidHostile(this._state.world.npcs.get(anchorId))) {
            this._target = anchorId;
            this._owns = false;
            this._live = true;
            this._acked = false;
            this._retries = 0;
            this._deadline = now + TUNING.ackTimeoutMs;
            this._foreignId = null;
        } else if (anchorId !== this._foreignId) {
            this._foreignId = anchorId;
            this._foreignSince = now;
        }
    }

    // --- the fight -----------------------------------------------------------------------------------------------

    // Upkeep of a running attack. Returns true when it was handled (still fighting); false to look for a new target.
    _keepFighting(now, me, pos) {
        const npc = this._state.world.npcs.get(this._target);
        if (!isValidHostile(npc) || this._blacklisted(this._target, now)) {
            this._forget();
            return false;
        }

        // The range rule applies to fights WE started; one the player started is theirs to walk away from. Past the
        // cancel radius it is let go (the selection stays), and it does not chase.
        if (this._owns) {
            const p = npc.positionAt(now);
            if (Math.hypot(p.x - pos.x, p.y - pos.y) > TUNING.cancelRadius) {
                if (this._live) {
                    this._targeting.stopAttack();
                    this._lastCmd = now;
                }
                this._forget();
                return false;
            }
        }

        if (!this._watchdog(now, me)) return false;
        this._status(Status.FIGHTING);
        return true;
    }

    // The silent-rejection watchdog. True while the attack is believed alive; false when it was abandoned.
    _watchdog(now, me) {
        if (me.isMoving) this._deadline = Math.max(this._deadline, now + TUNING.ackTimeoutMs); // the server's pursuit is walking us
        if (now < this._deadline) return true;
        if (this._retries === 0) {
            if (this._sendAttack(this._target, now)) {
                this._retries = 1;
                this._owns = true; // the running attack is the one we just sent, whoever started the fight
            }
            return true;
        }
        // Retried and still nothing: the server is ignoring this target.
        this._blacklist.set(this._target, now + TUNING.blacklistMs);
        if (this._state.targeting.targetId === this._target) {
            this._targeting.clearTarget();
            this._lastCmd = now;
        } else if (this._owns) {
            this._targeting.stopAttack();
            this._lastCmd = now;
        }
        this._forget();
        return false;
    }

    // The next fight: the sticky target if it still qualifies, else the best new one.
    _findAndEngage(now, pos) {
        const id = this._pick(now, pos);
        if (id === null) {
            this._forget();
            this._status(Status.IDLE, 'no target');
            return;
        }
        if (id !== this._target) this._forget();
        this._status(Status.FIGHTING);
        if (this._sendAttack(id, now)) {
            this._target = id;
            this._owns = true;
            this._live = true;
            this._acked = false;
            this._retries = 0;
            this._deadline = now + TUNING.ackTimeoutMs;
        }
    }

    _pick(now, pos) {
        const attackers = [...this._attackers.keys()].sort((a, b) => this._attackers.get(b) - this._attackers.get(a));
        return pick(this._state.world, pos, now, {
            radius: TUNING.engageRadius,
            current: this._target,
            currentRadius: TUNING.cancelRadius,
            selected: this._state.targeting.targetId,
            attackers,
            blacklist: this._blacklist,
        });
    }

    // AttackStart for `id`, subject to the throttles. True when it went out.
    _sendAttack(id, now) {
        if (now - this._lastCmd < TUNING.minCommandGapMs || now - (this._attackSent.get(id) ?? -Infinity) < TUNING.attackResendGapMs) {
            return false;
        }
        if (!this._targeting.setTarget(id, false, true)) return false; // the socket is down: nothing was sent, so nothing is engaged
        this._attackSent.set(id, now);
        this._lastCmd = now;
        this._acked = false;
        this._deadline = now + TUNING.ackTimeoutMs;
        return true;
    }

    // --- bookkeeping ---------------------------------------------------------------------------------------------

    // The server-side attack is gone (a move, a skill) but the target stays our sticky choice: it is re-sent when the
    // hands are free again.
    _loseAttack() {
        this._live = false;
        this._acked = false;
    }

    // Ends the fight in our books. No packet: callers that need AttackStop send it themselves. The attack anchor of a
    // fight we started goes with it, so a stale one is never mistaken for a fight the player started (see _reconcile).
    _forget() {
        if (this._owns && this._state.targeting.attackTargetId === this._target) this._state.targeting.clearAttackTarget();
        this._target = null;
        this._owns = false;
        this._live = false;
        this._acked = false;
        this._retries = 0;
        this._deadline = Infinity;
    }

    _clearMemory() {
        this._blacklist.clear();
        this._attackers.clear();
        this._attackSent.clear();
        this._foreignId = null;
        this._busyUntil = -Infinity;
    }

    _prune(now) {
        for (const [id, until] of this._blacklist) if (until <= now) this._blacklist.delete(id);
        for (const [id, at] of this._attackers) if (now - at > TUNING.attackerMemoryMs) this._attackers.delete(id);
        // The resend throttle only needs the last second or so; the rest is a leak that grows with every monster ever fought.
        for (const [id, at] of this._attackSent) if (now - at > 10 * TUNING.attackResendGapMs) this._attackSent.delete(id);
    }

    _blacklisted(id, now) {
        return (this._blacklist.get(id) ?? -Infinity) > now;
    }

    _status(status, reason = '') {
        this._state.autopilot.setStatus(AutoMode.ATTACK, status, reason);
    }

    /** `explicit` server ms, or the clock when the caller has none. */
    _now(explicit) {
        return explicit !== undefined && explicit !== null ? explicit : this._clock.now();
    }
}
