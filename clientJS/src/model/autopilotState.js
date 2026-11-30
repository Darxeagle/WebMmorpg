import { Emitter } from '../core/emitter.js';
import { AutoMode, labelOf } from './controlSettings.js';
import { t, tid } from '../i18n/index.js';

/** What the auto mode is doing. */
export const Status = Object.freeze({
    IDLE: 0, // nothing to do (mode off, or no monster in reach)
    SEEKING: 1, // Auto-battle looking for its next monster
    FIGHTING: 2, // has a target and is attacking / about to
    PAUSED: 3, // the player took over (reason: "moving", "casting", "gathering", "manual attack", "interacting")
    STOPPED: 4, // the mode is off and says why (reason: "died", "map changed", "timeout", "no response", ...)
    STARTING: 5, // Auto-battle was switched on and the server has not answered yet
});

/** How the server names a status (AutoBattleStatus.status) in terms of Status. Anything else reads as IDLE ("waiting"). */
export const WIRE_STATUS = Object.freeze({
    seeking: Status.SEEKING,
    fighting: Status.FIGHTING,
    paused: Status.PAUSED,
    stopped: Status.STOPPED,
});

export function statusFromWire(wire) {
    return Object.hasOwn(WIRE_STATUS, wire) ? WIRE_STATUS[wire] : Status.IDLE;
}

/**
 * The reasons the client and the server name (AutoBattleStatus.reason, the server's AutoBattleController.Reason* constants; the client's own: "no target",
 * "no response", "map changed") -> the string id of their wording. A reason that is not listed (a newer server's) is shown as the server sent it.
 */
export const REASON_IDS = Object.freeze({
    moving: tid('autopilot.reason.moving'),
    casting: tid('autopilot.reason.casting'),
    gathering: tid('autopilot.reason.gathering'),
    'manual attack': tid('autopilot.reason.manual_attack'),
    interacting: tid('autopilot.reason.interacting'),
    died: tid('autopilot.reason.died'),
    dead: tid('autopilot.reason.dead'),
    timeout: tid('autopilot.reason.timeout'),
    error: tid('autopilot.reason.error'),
    found: tid('autopilot.reason.found'),
    'no target': tid('autopilot.reason.no_target'),
    'no response': tid('autopilot.reason.no_response'),
    'map changed': tid('autopilot.reason.map_changed'),
});

function reasonText(reason) {
    return Object.hasOwn(REASON_IDS, reason) ? t(REASON_IDS[reason]) : reason;
}

/**
 * The badge text: "Auto-battle: fighting", "Auto-attack: paused (moving)", "Auto-battle stopped: died"; '' when there
 * is nothing to show (mode off and not stopped).
 */
export function describe(forMode, forStatus, forReason = '') {
    const mode = labelOf(forMode);
    if (mode === '') return '';
    const reason = reasonText(forReason);
    switch (forStatus) {
        case Status.SEEKING: return t('autopilot.seeking', { mode });
        case Status.FIGHTING: return t('autopilot.fighting', { mode });
        case Status.PAUSED: return forReason !== '' ? t('autopilot.paused_reason', { mode, reason }) : t('autopilot.paused', { mode });
        case Status.STOPPED: return forReason !== '' ? t('autopilot.stopped_reason', { mode, reason }) : t('autopilot.stopped', { mode });
        case Status.STARTING: return t('autopilot.starting', { mode });
        default: return t('autopilot.waiting', { mode });
    }
}

// What the auto mode is doing right now, for the HUD badge next to the stick. Runtime only (never persisted). Two
// writers, one per mode: the Auto-attack controller (mode ATTACK) and the Auto-battle link (mode BATTLE, relaying what
// the server says). `mode` is the AutoMode this status belongs to, so a STOPPED status can still say which mode
// stopped after the mode itself has gone back to OFF - and so a writer can clear only its own status (clearIf).
// Event: 'status_changed'(status, reason). Port of autopilot_state.gd.
export class AutopilotState extends Emitter {
    constructor() {
        super();
        this.mode = AutoMode.OFF;
        this.status = Status.IDLE;
        this.reason = '';
    }

    /** Emits status_changed only when something differs from the current state. */
    setStatus(newMode, newStatus, newReason = '') {
        if (newMode === this.mode && newStatus === this.status && newReason === this.reason) return;
        this.mode = newMode;
        this.status = newStatus;
        this.reason = newReason;
        this.emit('status_changed', this.status, this.reason);
    }

    reset() {
        this.setStatus(AutoMode.OFF, Status.IDLE, '');
    }

    /**
     * Clears the status only if it belongs to `ownerMode`: a writer that stops must not wipe what the other one has
     * said (a BATTLE "stopped: died" survives Auto-attack going off, and the other way round).
     */
    clearIf(ownerMode) {
        if (this.mode === ownerMode) this.reset();
    }

    text() {
        return describe(this.mode, this.status, this.reason);
    }
}

AutopilotState.Status = Status;
AutopilotState.statusFromWire = statusFromWire;
AutopilotState.describe = describe;
