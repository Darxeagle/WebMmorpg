import { AutoMode } from '../../model/controlSettings.js';
import { Status, statusFromWire } from '../../model/autopilotState.js';
import * as read from '../../model/read.js';

// The client's whole side of Auto-battle. The fighting itself is a driver on the SERVER (it picks monsters, attacks,
// casts the ticked skills, and keeps going while the player is offline); this is the only code that tells it to start or
// stop, and the only code that reads what it answers (AutoBattleStatus). Port of auto_battle_link.gd.
//
// The local idea of "it is on" is `controls.autoMode === BATTLE` (the button, the hotbar marks). The link keeps that in
// step with the server:
//   - The INTENT is that mode. Whenever it, or the skills to cast, differ from what the server was last told (switched
//     on, switched off, ticked skills changed while on), the full state goes out: SetAutoBattle {enabled, skills}. The
//     scheme does not matter: switching to the mouse scheme never stops it.
//   - Optimistic: the button lights at once and the badge says "starting" until the server answers. One ON is in flight
//     at a time (a newer ON, or a changed skill list, waits for the answer and goes out then); an OFF is never held
//     back; the latest intent wins.
//   - Every toggle is answered by exactly one AutoBattleStatus carrying `ack`. Answers to older toggles are ignored:
//     only the one that settles the newest says where things stand. No answer for ANSWER_TIMEOUT_MS (a closed socket and
//     a failed send look the same) -> back to OFF, one best-effort OFF, "stopped: no response".
//   - The SERVER is the only truth. An unsolicited `enabled: true` (a login that attached to a character that was left
//     fighting) turns the local mode to BATTLE WITHOUT echoing a packet and adopts the skills the server is casting; an
//     `enabled: false` while we believe it is on (it died, changed map, timed out, was refused) turns it off locally,
//     again without echoing, and the badge says why.
//   - A dropped connection changes nothing here: the character keeps fighting, and the next login's first status
//     confirms it or clears it. At a session boundary (entering or leaving the world, ControlSettings.dropBattle) and on
//     reset_done the local intent is forgotten WITHOUT sending anything - Log Out and Switch Character say nothing about
//     Auto-battle either, the character is meant to keep fighting.
//
// Auto-attack is a different mode; the order the two react to a switch in is createControllers's (see index.js).

/** How long a toggle may stay unanswered. */
export const ANSWER_TIMEOUT_MS = 3000;

export class AutoBattleLink {
    /**
     * @param {import('../../model/gameState.js').GameState} state
     * @param {import('../../net/commands.js').GameCommands} commands
     * @param {{now: () => number}} clock the clock tick() times are measured on
     */
    constructor(state, commands, clock) {
        this._state = state;
        this._controls = state.controls;
        this._commands = commands;
        this._clock = clock;

        /** What the server was last told (or told us): running or not, and the skill list that went with it. */
        this._toldOn = false;
        this._toldSkills = [];
        /** Toggles sent that have not been answered yet (an AutoBattleStatus with `ack`), and since when the wait has gone on. */
        this._unanswered = 0;
        this._waitingSince = 0;
        /**
         * True while the link itself changes ControlSettings (adopting what the server says, giving up): that change is
         * the server's word, not the player's, and must not be echoed back.
         */
        this._applying = false;

        this._offs = [
            this._controls.on('changed', () => this._sync()),
            this._controls.on('per_session_mode_dropping', () => this.reset()),
            state.on('reset_done', () => this.reset()),
            state.on('auto_battle_status', (p) => this.onStatus(p)),
        ];
    }

    dispose() {
        for (const off of this._offs) off();
        this._offs = [];
    }

    // --- queries (tests, HUD) ------------------------------------------------------------------------------------

    /** Whether the server is believed to be running Auto-battle (as last told, or as it told us). */
    isOn() {
        return this._toldOn;
    }

    /** Whether a toggle is waiting for its answer. */
    isWaiting() {
        return this._unanswered > 0;
    }

    // --- what the rest of the client tells us --------------------------------------------------------------------

    /** Called ~5 times a second: gives up on a toggle that is never answered. */
    tick(nowMs) {
        if (this._unanswered > 0 && nowMs - this._waitingSince >= ANSWER_TIMEOUT_MS) this._giveUp();
    }

    /**
     * AutoBattleStatus {enabled, status, reason, targetId?, skills?, ack?}: the server's word, owner-only. Sent on every
     * toggle (`ack` echoes the request), on every change of what the driver is doing, and once in the burst after
     * Spawned.
     */
    onStatus(p) {
        const enabled = read.flag(p, 'enabled');
        if (p.ack !== undefined && p.ack !== null && this._unanswered > 0) {
            this._unanswered -= 1;
            this._waitingSince = this._clock.now();
        }
        if (this._unanswered > 0) {
            // More answers are on their way, so this one describes a state we have already moved on from - unless it is
            // plainly the running driver reporting (a status change that beat the answer to our ON).
            if (enabled && this._toldOn) this._show(p);
            return;
        }
        this._settle(p, enabled);
        this._sync();
    }

    /** Forgets the local intent without sending anything: a new world entry, leaving the world. */
    reset() {
        this._toldOn = false;
        this._toldSkills = [];
        this._unanswered = 0;
    }

    // --- the server's word ---------------------------------------------------------------------------------------

    // Nothing is outstanding: `p` says where things stand.
    _settle(p, enabled) {
        if (enabled) {
            if (this._toldOn) {
                this._show(p);
            } else if (this._controls.autoMode === AutoMode.BATTLE) {
                this._toldOn = true; // it runs although our last word was OFF; _sync re-sends the skills if they differ
                this._show(p);
            } else {
                this._adopt(p);
            }
        } else if (this._toldOn) {
            this._stopped(read.text(p, 'reason'));
        }
        // else: the confirmation of an OFF we sent, or a redundant status - nothing to say (a "stopped: ..." stays up)
    }

    // The server runs Auto-battle that this client did not ask for (a login to a character that was left fighting):
    // turn the local mode on and take over the skills it is casting. No packet goes back.
    _adopt(p) {
        this._applying = true;
        if (Array.isArray(p.skills)) this._controls.setAutoSkills(p.skills);
        this._controls.setAutoMode(AutoMode.BATTLE);
        this._applying = false;
        this._toldOn = true;
        this._toldSkills = this._wantedSkills();
        this._show(p);
    }

    // The server says it is off while we believed it on: refused, died, changed map, timed out. Off locally, no echo.
    _stopped(reason) {
        this._toldOn = false;
        this._setModeOff();
        this._state.autopilot.setStatus(AutoMode.BATTLE, Status.STOPPED, reason);
    }

    _show(p) {
        this._state.autopilot.setStatus(AutoMode.BATTLE, statusFromWire(read.text(p, 'status')), read.text(p, 'reason'));
    }

    // --- the player's word ---------------------------------------------------------------------------------------

    // Brings the server in line with the intent. Runs on every ControlSettings change and after every settled answer.
    _sync() {
        if (this._applying) return;
        if (this._controls.autoMode !== AutoMode.BATTLE) {
            if (this._toldOn) this._sendOff();
            return;
        }
        if (this._unanswered > 0) return; // one toggle in flight at a time: the answer runs this again
        const skills = this._wantedSkills();
        if (this._toldOn && sameList(skills, this._toldSkills)) return;
        this._sendOn(skills);
    }

    _sendOn(skills) {
        const starting = !this._toldOn;
        this._toldOn = true;
        this._toldSkills = skills;
        this._commands.setAutoBattle(true, skills); // a failed send is just an answer that never comes (tick gives up)
        this._awaitAnswer();
        if (starting) this._state.autopilot.setStatus(AutoMode.BATTLE, Status.STARTING);
    }

    _sendOff() {
        this._toldOn = false;
        if (this._commands.setAutoBattle(false, this._toldSkills)) this._awaitAnswer();
        this._state.autopilot.clearIf(AutoMode.BATTLE);
    }

    // No answer in time: the server is not listening (a closed socket, a dead connection). The button goes dark and the
    // badge says so; one OFF is tried anyway in case the ON got through.
    _giveUp() {
        this._unanswered = 0;
        const wasOn = this._controls.autoMode === AutoMode.BATTLE;
        this._toldOn = false;
        this._setModeOff();
        this._commands.setAutoBattle(false, this._toldSkills);
        if (wasOn) this._state.autopilot.setStatus(AutoMode.BATTLE, Status.STOPPED, 'no response');
    }

    // --- bookkeeping ---------------------------------------------------------------------------------------------

    _awaitAnswer() {
        if (this._unanswered === 0) this._waitingSince = this._clock.now();
        this._unanswered += 1;
    }

    // The ticked skills Auto-battle may cast, ascending: the hotbar skills among them (the catalog also lists
    // auto-attack swings and monster skills, which are not the player's to choose).
    _wantedSkills() {
        return this._controls.autoSkills.filter((id) => this._state.hotbar.isManualSkill(id));
    }

    _setModeOff() {
        if (this._controls.autoMode !== AutoMode.BATTLE) return;
        this._applying = true;
        this._controls.setAutoMode(AutoMode.OFF);
        this._applying = false;
    }
}

function sameList(a, b) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
}
